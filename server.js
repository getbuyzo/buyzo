
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const admin = require("firebase-admin");
const crypto = require("crypto");

const registerCustomerCareTaskRoutes = require("./customer-care-tasks");
const registerCustomerCareChatRoutes = require("./customer-care-chat");
const registerCustomerCareCallRoutes = require("./customer-care-calls");

const app = express();
const PORT = process.env.PORT || 3000;

let db = null;
let firebaseReady = false;

const allowedOrigins = (
  process.env.ALLOWED_ORIGINS ||
  "https://getbuyzo.github.io"
).split(",").map(x => x.trim()).filter(Boolean);

app.use(helmet());

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    callback(new Error("Origin not allowed"));
  }
}));

app.use(express.json({
  limit: "1mb",
  verify(req, res, buf) {
    req.rawBody = buf.toString("utf8");
  }
}));

/* ---------------- API RATE LIMIT ---------------- */

app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  standardHeaders: "draft-8",
  legacyHeaders: false,

  skip(req) {
    const path = req.path;

    if (
      req.method === "GET" &&
      (
        path === "/customer-care/tasks/current" ||
        path === "/customer-care/chat/messages" ||
        path === "/admin/customer-care/tasks" ||
        path === "/admin/customer-care/chat" ||
        /^\/admin\/customer-care\/chat\/[^/]+\/messages$/.test(path)
      )
    ) {
      return true;
    }

    if (
      req.method === "POST" &&
      path === "/customer-care/heartbeat"
    ) {
      return true;
    }

    return false;
  },

  message: {
    success: false,
    message: "Too many requests. Please try again later."
  }
}));

/* ---------------- FIREBASE ---------------- */

try {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (raw) {
    admin.initializeApp({
      credential: admin.credential.cert(JSON.parse(raw))
    });

    db = admin.firestore();
    firebaseReady = true;
    console.log("Firebase Admin connected.");
  }
} catch (error) {
  console.error("Firebase initialization failed:", error.message);
}

/* ---------------- COMMON HELPERS ---------------- */

function cashfreeConfigured() {
  return Boolean(
    process.env.CASHFREE_APP_ID &&
    process.env.CASHFREE_SECRET_KEY
  );
}

function cashfreeBaseUrl() {
  return process.env.CASHFREE_ENV === "production"
    ? "https://api.cashfree.com/pg"
    : "https://sandbox.cashfree.com/pg";
}

async function cashfreeRequest(path, options = {}) {
  if (!cashfreeConfigured()) {
    throw new Error("Cashfree credentials are not configured.");
  }

  const response = await fetch(cashfreeBaseUrl() + path, {
    method: options.method || "GET",
    headers: {
      "x-client-id": process.env.CASHFREE_APP_ID,
      "x-client-secret": process.env.CASHFREE_SECRET_KEY,
      "x-api-version": "2025-01-01",
      "Accept": "application/json",
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    console.error("Cashfree API error:", response.status, data);
    throw new Error("Cashfree payment service request failed.");
  }

  return data;
}

function getStaffOnlineStatus(data) {
  if (
    data.active !== true ||
    data.availability !== "online"
  ) {
    return false;
  }

  const lastSeen = data.lastSeenAt?.toDate
    ? data.lastSeenAt.toDate().getTime()
    : 0;

  return lastSeen > 0 && Date.now() - lastSeen <= 90000;
}

/* ---------------- HEALTH ---------------- */

app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "BUYZO Backend",
    status: "running",
    firebase: firebaseReady ? "connected" : "not_configured",
    cashfree: cashfreeConfigured() ? "configured" : "not_configured",
    cashfreeEnvironment: process.env.CASHFREE_ENV || "sandbox"
  });
});

/* ---------------- AUTHENTICATION ---------------- */

async function authenticate(req, res, next) {
  try {
    if (!firebaseReady) {
      return res.status(503).json({
        success: false,
        message: "Firebase not configured."
      });
    }

    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ")
      ? header.slice(7)
      : "";

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Authentication required."
      });
    }

    req.user = await admin.auth().verifyIdToken(token, true);
    next();

  } catch (error) {
    res.status(401).json({
      success: false,
      message: "Invalid or expired login session."
    });
  }
}

async function requireAdmin(req, res, next) {
  try {
    const snap = await db.collection("admins")
      .doc(req.user.uid)
      .get();

    if (!snap.exists || snap.data().role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Admin access denied."
      });
    }

    next();
  } catch (error) {
    next(error);
  }
}

async function requireCustomerCareStaff(req, res, next) {
  try {
    const staffSnap = await db.collection("customerCareStaff")
      .doc(req.user.uid)
      .get();

    if (!staffSnap.exists) {
      return res.status(403).json({
        success: false,
        message: "Customer Care staff access denied."
      });
    }

    const staff = staffSnap.data();

    if (staff.active !== true) {
      return res.status(403).json({
        success: false,
        message: "Your staff account is disabled."
      });
    }

    req.staff = staff;
    next();

  } catch (error) {
    next(error);
  }
}

/* ---------------- CUSTOMER CARE TASK ROUTES ---------------- */

registerCustomerCareTaskRoutes({
  app,
  db,
  admin,
  authenticate,
  requireAdmin,
  requireCustomerCareStaff,
  getStaffOnlineStatus
});

/* ---------------- CUSTOMER CARE PRIVATE CHAT ROUTES ---------------- */

registerCustomerCareChatRoutes({
  app,
  db,
  admin,
  authenticate,
  requireAdmin,
  requireCustomerCareStaff
});

/* ---------------- CUSTOMER CARE AUDIO CALL ROUTES ---------------- */

registerCustomerCareCallRoutes({
  app,
  db,
  admin,
  authenticate,
  requireAdmin,
  requireCustomerCareStaff
});

/* ---------------- ADMIN VERIFICATION ---------------- */

app.get(
  "/api/admin/verify",
  authenticate,
  requireAdmin,
  (req, res) => {
    res.json({
      success: true,
      uid: req.user.uid,
      role: "admin"
    });
  }
);

/* ---------------- CUSTOMER CARE EMPLOYEE MANAGEMENT ---------------- */

app.post(
  "/api/admin/customer-care/staff",
  authenticate,
  requireAdmin,
  async (req, res) => {
    let createdUser = null;

    try {
      const { name, email, password } = req.body || {};

      const cleanName = String(name || "").trim();
      const cleanEmail = String(email || "").trim().toLowerCase();

      if (
        cleanName.length < 2 ||
        cleanName.length > 80 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
        typeof password !== "string" ||
        password.length < 6 ||
        password.length > 128
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid name, email and password of at least 6 characters."
        });
      }

      createdUser = await admin.auth().createUser({
        email: cleanEmail,
        password,
        displayName: cleanName,
        disabled: false,
        emailVerified: false
      });

      const staffData = {
        uid: createdUser.uid,
        name: cleanName,
        email: cleanEmail,
        role: "customer_care",
        active: true,
        availability: "offline",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: req.user.uid,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };

      try {
        await db.collection("customerCareStaff")
          .doc(createdUser.uid)
          .set(staffData);
      } catch (firestoreError) {
        await admin.auth().deleteUser(createdUser.uid);
        createdUser = null;
        throw firestoreError;
      }

      res.status(201).json({
        success: true,
        message: "Customer Care employee created successfully.",
        employee: {
          uid: createdUser.uid,
          name: cleanName,
          email: cleanEmail,
          role: "customer_care",
          active: true,
          availability: "offline"
        }
      });

    } catch (error) {
      console.error("Staff creation failed:", error.message);

      if (error.code === "auth/email-already-exists") {
        return res.status(409).json({
          success: false,
          message: "This email is already registered."
        });
      }

      if (error.code === "auth/invalid-email") {
        return res.status(400).json({
          success: false,
          message: "Invalid email address."
        });
      }

      if (error.code === "auth/weak-password") {
        return res.status(400).json({
          success: false,
          message: "Please use a stronger password."
        });
      }

      res.status(500).json({
        success: false,
        message: "Could not create employee account."
      });
    }
  }
);

app.get(
  "/api/admin/customer-care/staff",
  authenticate,
  requireAdmin,
  async (req, res, next) => {
    try {
      const snap = await db.collection("customerCareStaff")
        .orderBy("createdAt", "desc")
        .limit(200)
        .get();

      res.json({
        success: true,
        employees: snap.docs.map(item => {
          const data = item.data();

          return {
            uid: item.id,
            name: data.name || "",
            email: data.email || "",
            role: data.role || "customer_care",
            active: data.active === true,
            availability: getStaffOnlineStatus(data)
              ? "online"
              : "offline",
            createdAt: data.createdAt || null,
            lastSeenAt: data.lastSeenAt || null
          };
        })
      });

    } catch (error) {
      next(error);
    }
  }
);

app.patch(
  "/api/admin/customer-care/staff/:uid/status",
  authenticate,
  requireAdmin,
  async (req, res) => {
    try {
      const uid = String(req.params.uid || "");
      const active = req.body?.active;

      if (!uid || typeof active !== "boolean") {
        return res.status(400).json({
          success: false,
          message: "A valid employee ID and active status are required."
        });
      }

      const staffRef = db.collection("customerCareStaff").doc(uid);
      const staffSnap = await staffRef.get();

      if (!staffSnap.exists) {
        return res.status(404).json({
          success: false,
          message: "Employee not found."
        });
      }

      await admin.auth().updateUser(uid, {
        disabled: !active
      });

      await staffRef.update({
        active,
        availability: "offline",
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid
      });

      res.json({
        success: true,
        message: active
          ? "Employee account enabled."
          : "Employee account disabled.",
        uid,
        active
      });

    } catch (error) {
      console.error("Staff status update failed:", error.message);

      if (error.code === "auth/user-not-found") {
        return res.status(404).json({
          success: false,
          message: "Firebase employee account not found."
        });
      }

      res.status(500).json({
        success: false,
        message: "Could not update employee status."
      });
    }
  }
);

/* ---------------- CUSTOMER CARE ME ---------------- */

app.get(
  "/api/customer-care/me",
  authenticate,
  requireCustomerCareStaff,
  (req, res) => {
    res.json({
      success: true,
      employee: {
        uid: req.user.uid,
        name: req.staff.name || "",
        email: req.staff.email || req.user.email || "",
        role: "customer_care",
        active: true,
        availability: getStaffOnlineStatus(req.staff)
          ? "online"
          : "offline"
      }
    });
  }
);

/* ---------------- CUSTOMER CARE PRESENCE ---------------- */

app.patch(
  "/api/customer-care/presence",
  authenticate,
  requireCustomerCareStaff,
  async (req, res) => {
    try {
      const availability = req.body?.availability;

      if (!["online", "offline"].includes(availability)) {
        return res.status(400).json({
          success: false,
          message: "Availability must be online or offline."
        });
      }

      const staffRef = db.collection("customerCareStaff")
        .doc(req.user.uid);

      await staffRef.update({
        availability,
        lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      res.json({
        success: true,
        availability,
        message: availability === "online"
          ? "You are now Online."
          : "You are now Offline."
      });

    } catch (error) {
      console.error("Presence update failed:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not update availability."
      });
    }
  }
);

app.post(
  "/api/customer-care/heartbeat",
  authenticate,
  requireCustomerCareStaff,
  async (req, res) => {
    try {
      const staffRef = db.collection("customerCareStaff")
        .doc(req.user.uid);

      await staffRef.update({
        lastSeenAt: admin.firestore.FieldValue.serverTimestamp()
      });

      res.json({
        success: true,
        message: "Heartbeat received."
      });

    } catch (error) {
      console.error("Heartbeat failed:", error.message);

      res.status(500).json({
        success: false,
        message: "Heartbeat failed."
      });
    }
  }
);

app.get(
  "/api/admin/customer-care/presence",
  authenticate,
  requireAdmin,
  async (req, res, next) => {
    try {
      const snap = await db.collection("customerCareStaff")
        .limit(200)
        .get();

      const employees = snap.docs.map(doc => {
        const data = doc.data();

        return {
          uid: doc.id,
          name: data.name || "",
          email: data.email || "",
          active: data.active === true,
          availability: getStaffOnlineStatus(data)
            ? "online"
            : "offline",
          lastSeenAt: data.lastSeenAt || null
        };
      });

      res.json({
        success: true,
        employees
      });

    } catch (error) {
      next(error);
    }
  }
);

/* ---------------- CUSTOMER CARE REVIEWS ---------------- */

app.post(
  "/api/customer-care/reviews",
  authenticate,
  async (req, res) => {
    try {
      const callId = String(req.body?.callId || "").trim();
      const rating = Number(req.body?.rating);
      const note = typeof req.body?.note === "string"
        ? req.body.note.trim()
        : "";

      if (
        !callId ||
        callId.length > 150 ||
        !Number.isInteger(rating) ||
        rating < 1 ||
        rating > 5 ||
        note.length > 1000
      ) {
        return res.status(400).json({
          success: false,
          message: "Enter a valid call ID, rating and note."
        });
      }

      const callRef = db.collection("customerCareCalls").doc(callId);
      const reviewRef = db.collection("customerCareReviews").doc(callId);

      await db.runTransaction(async transaction => {
        const callSnap = await transaction.get(callRef);

        if (!callSnap.exists) {
          const error = new Error("Call not found.");
          error.status = 404;
          throw error;
        }

        const call = callSnap.data();

        if (call.customerUid !== req.user.uid) {
          const error = new Error("You cannot review this call.");
          error.status = 403;
          throw error;
        }

        if (call.status !== "completed") {
          const error = new Error("Only completed calls can be reviewed.");
          error.status = 400;
          throw error;
        }

        if (!call.employeeUid) {
          const error = new Error("Call employee information is missing.");
          error.status = 400;
          throw error;
        }

        const existingReview = await transaction.get(reviewRef);

        if (existingReview.exists) {
          const error = new Error("You have already reviewed this call.");
          error.status = 409;
          throw error;
        }

        transaction.create(reviewRef, {
          callId,
          customerUid: req.user.uid,
          employeeUid: call.employeeUid,
          employeeName: String(call.employeeName || ""),
          rating,
          note,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      });

      return res.status(201).json({
        success: true,
        message: "Thank you! Your review has been submitted."
      });

    } catch (error) {
      if (error.status) {
        return res.status(error.status).json({
          success: false,
          message: error.message
        });
      }

      console.error("Review submission failed:", error.message);

      return res.status(500).json({
        success: false,
        message: "Could not submit your review."
      });
    }
  }
);

app.get(
  "/api/admin/customer-care/reviews",
  authenticate,
  requireAdmin,
  async (req, res) => {
    try {
      const snap = await db.collection("customerCareReviews")
        .orderBy("createdAt", "desc")
        .limit(100)
        .get();

      res.json({
        success: true,
        reviews: snap.docs.map(doc => ({
          id: doc.id,
          ...doc.data()
        }))
      });
    } catch (error) {
      console.error("Review loading failed:", error.message);

      res.status(500).json({
        success: false,
        message: "Could not load customer reviews."
      });
    }
  }
);

/* ---------------- CASHFREE PAYMENT ---------------- */

app.post("/api/payments/create-order", authenticate, async (req, res) => {
  try {
    if (!cashfreeConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Cashfree is not configured."
      });
    }

    const {
      items,
      name,
      phone,
      address,
      pin
    } = req.body || {};

    if (!Array.isArray(items) || !items.length || items.length > 30) {
      return res.status(400).json({
        success: false,
        message: "Invalid cart items."
      });
    }

    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof phone !== "string" ||
      !/^[6-9]\d{9}$/.test(phone) ||
      typeof address !== "string" ||
      !address.trim() ||
      typeof pin !== "string" ||
      !/^\d{6}$/.test(pin)
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid delivery details are required."
      });
    }

    const orderItems = [];
    let total = 0;

    for (const item of items) {
      const productId = String(item.productId || "");
      const quantity = Number(item.qty);

      if (
        !productId ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 20
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid product or quantity."
        });
      }

      const productSnap = await db.collection("products")
        .doc(productId)
        .get();

      if (!productSnap.exists) {
        return res.status(400).json({
          success: false,
          message: "A selected product is unavailable."
        });
      }

      const product = productSnap.data();
      const price = Number(product.price);

      if (
        product.active === false ||
        !Number.isFinite(price) ||
        price <= 0
      ) {
        return res.status(400).json({
          success: false,
          message: "A selected product is unavailable."
        });
      }

      orderItems.push({
        productId,
        name: String(product.name || "Product"),
        price,
        qty: quantity
      });

      total += price * quantity;
    }

    total = Number(total.toFixed(2));

    if (!Number.isFinite(total) || total <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid order amount."
      });
    }

    const orderId =
      "bz_" + Date.now() + "_" + crypto.randomBytes(5).toString("hex");

    const customerId = req.user.uid;

    const siteUrl = (
      process.env.SITE_URL ||
      "https://getbuyzo.github.io/buyzo"
    ).replace(/\/$/, "");

    const backendUrl = (
      process.env.BACKEND_URL ||
      "https://buyzo-53i6.onrender.com"
    ).replace(/\/$/, "");

    const cashfreeOrder = await cashfreeRequest("/orders", {
      method: "POST",
      headers: {
        "x-idempotency-key": crypto.randomUUID()
      },
      body: {
        order_id: orderId,
        order_amount: total,
        order_currency: "INR",
        customer_details: {
          customer_id: customerId,
          customer_name: name.trim(),
          customer_email: req.user.email || "customer@buyzo.in",
          customer_phone: phone
        },
        order_meta: {
          return_url:
            siteUrl + "/payment-return.html?order_id={order_id}",
          notify_url: backendUrl + "/api/payments/webhook"
        },
        order_note: "BUYZO customer order"
      }
    });

    await db.collection("orders").doc(orderId).set({
      orderNumber: orderId,
      userId: customerId,
      customerName: name.trim(),
      customerEmail: req.user.email || "",
      phone,
      address: address.trim(),
      pin,
      items: orderItems,
      total,
      currency: "INR",
      status: "Pending",
      paymentStatus: "PENDING",
      paymentGateway: "Cashfree",
      cashfreeOrderId: cashfreeOrder.order_id,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    res.json({
      success: true,
      orderId: cashfreeOrder.order_id,
      paymentSessionId: cashfreeOrder.payment_session_id,
      orderAmount: total,
      currency: "INR"
    });

  } catch (error) {
    console.error("Payment order creation failed:", error.message);

    res.status(500).json({
      success: false,
      message: "Could not create payment order."
    });
  }
});

/* ---------------- CASHFREE VERIFICATION ---------------- */

async function verifyCashfreeOrder(orderId) {
  const payments = await cashfreeRequest(
    "/orders/" + encodeURIComponent(orderId) + "/payments"
  );

  const successfulPayment = Array.isArray(payments)
    ? payments.find(p => p.payment_status === "SUCCESS")
    : null;

  const pendingPayment = Array.isArray(payments)
    ? payments.find(p => p.payment_status === "PENDING")
    : null;

  return {
    paid: Boolean(successfulPayment),
    status: successfulPayment
      ? "SUCCESS"
      : pendingPayment
        ? "PENDING"
        : "FAILED",
    payment: successfulPayment || pendingPayment || null
  };
}

async function updatePaymentRecord(orderId, result) {
  const ref = db.collection("orders").doc(orderId);
  const snap = await ref.get();

  if (!snap.exists) {
    throw new Error("BUYZO order not found.");
  }

  const existing = snap.data();

  if (existing.paymentStatus === "PAID") {
    return;
  }

  if (result.paid) {
    await ref.update({
      paymentStatus: "PAID",
      status: "Confirmed",
      paymentGateway: "Cashfree",
      paymentId: result.payment?.cf_payment_id
        ? String(result.payment.cf_payment_id)
        : null,
      paidAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } else {
    await ref.update({
      paymentStatus: result.status,
      paymentGateway: "Cashfree",
      paymentCheckedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  }
}

app.get(
  "/api/payments/:orderId/verify",
  authenticate,
  async (req, res) => {
    try {
      const orderId = String(req.params.orderId || "");

      const orderSnap = await db.collection("orders")
        .doc(orderId)
        .get();

      if (!orderSnap.exists) {
        return res.status(404).json({
          success: false,
          message: "Order not found."
        });
      }

      const order = orderSnap.data();

      if (order.userId !== req.user.uid) {
        return res.status(403).json({
          success: false,
          message: "Order access denied."
        });
      }

      if (order.paymentStatus === "PAID") {
        return res.json({
          success: true,
          orderId,
          paymentStatus: "PAID"
        });
      }

      const result = await verifyCashfreeOrder(orderId);
      await updatePaymentRecord(orderId, result);

      res.json({
        success: true,
        orderId,
        paymentStatus: result.paid ? "PAID" : result.status
      });

    } catch (error) {
      console.error("Payment verification failed:", error.message);

      res.status(500).json({
        success: false,
        message: "Payment verification failed."
      });
    }
  }
);

app.post("/api/payments/webhook", async (req, res) => {
  try {
    const signature = req.headers["x-webhook-signature"];
    const timestamp = req.headers["x-webhook-timestamp"];
    const secret = process.env.CASHFREE_SECRET_KEY;

    if (!secret || !signature || !timestamp || !req.rawBody) {
      return res.status(400).send("Invalid webhook.");
    }

    const expected = crypto
      .createHmac("sha256", secret)
      .update(timestamp + req.rawBody)
      .digest("base64");

    const receivedBuffer = Buffer.from(String(signature));
    const expectedBuffer = Buffer.from(expected);

    if (
      receivedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(receivedBuffer, expectedBuffer)
    ) {
      return res.status(401).send("Invalid signature.");
    }

    const event = req.body || {};
    const orderId = event.data?.order?.order_id;
    const paymentStatus = event.data?.payment?.payment_status;

    if (!orderId) {
      return res.status(200).send("Webhook received.");
    }

    if (paymentStatus === "SUCCESS") {
      await updatePaymentRecord(orderId, {
        paid: true,
        status: "SUCCESS",
        payment: event.data.payment
      });
    }

    res.status(200).send("Webhook processed.");

  } catch (error) {
    console.error("Cashfree webhook failed:", error.message);
    res.status(500).send("Webhook processing failed.");
  }
});

/* ---------------- AUTOMATION ---------------- */

function getIndiaDateKey() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

async function runHealthCheck() {
  await db.collection("automationRuns").add({
    task: "health_check",
    status: "success",
    backend: "running",
    firebase: firebaseReady,
    executedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return {
    task: "health_check",
    status: "success",
    firebase: firebaseReady
  };
}

async function runDailySummary() {
  const [orders, products] = await Promise.all([
    db.collection("orders").count().get(),
    db.collection("products").count().get()
  ]);

  const date = getIndiaDateKey();

  const report = {
    date,
    orderCount: orders.data().count,
    productCount: products.data().count,
    generatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  await db.collection("automationReports")
    .doc("daily-" + date)
    .set(report, { merge: true });

  await db.collection("automationRuns").add({
    task: "daily_summary",
    status: "success",
    date,
    orderCount: report.orderCount,
    productCount: report.productCount,
    executedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return {
    task: "daily_summary",
    status: "success",
    date,
    orderCount: report.orderCount,
    productCount: report.productCount
  };
}

app.post("/api/automation/run", async (req, res) => {
  try {
    const configured = process.env.CRON_SECRET;
    const supplied = req.headers["x-automation-secret"];

    if (!firebaseReady) {
      return res.status(503).json({
        success: false,
        message: "Firebase not configured."
      });
    }

    if (!configured || typeof supplied !== "string") {
      return res.status(401).json({
        success: false,
        message: "Automation authorization required."
      });
    }

    const a = Buffer.from(configured);
    const b = Buffer.from(supplied);

    if (
      a.length !== b.length ||
      !crypto.timingSafeEqual(a, b)
    ) {
      return res.status(401).json({
        success: false,
        message: "Invalid automation authorization."
      });
    }

    let result;

    if (req.body?.task === "health_check") {
      result = await runHealthCheck();
    } else if (req.body?.task === "daily_summary") {
      result = await runDailySummary();
    } else {
      return res.status(400).json({
        success: false,
        message: "Unknown automation task."
      });
    }

    res.json({ success: true, result });

  } catch (error) {
    console.error("Automation failed:", error.message);

    res.status(500).json({
      success: false,
      message: "Automation task failed."
    });
  }
});

/* ---------------- ADMIN STATUS & REPORTS ---------------- */

app.get(
  "/api/admin/status",
  authenticate,
  requireAdmin,
  (req, res) => {
    res.json({
      success: true,
      backend: "running",
      firebase: firebaseReady,
      automations: {
        authentication: "ready",
        secureAdminAccess: "ready",
        customerCareEmployeeManagement: "ready",
        customerCarePresence: "ready",
        customerCareReviews: "ready",
        customerCareTaskAssignment: "ready",
        customerCarePrivateChat: "ready",
        customerCareAudioCalls: "ready",
        automationFramework: "ready",
        supplierIntegrations: "awaiting_authorized_api",
        paymentIntegration: cashfreeConfigured()
          ? "cashfree_sandbox_configured"
          : "not_configured",
        scheduledTasks: process.env.CRON_SECRET
          ? "configured"
          : "not_configured",
        orderManagement: "manual"
      }
    });
  }
);

app.get(
  "/api/admin/automation-runs",
  authenticate,
  requireAdmin,
  async (req, res, next) => {
    try {
      const snap = await db.collection("automationRuns")
        .orderBy("executedAt", "desc")
        .limit(20)
        .get();

      res.json({
        success: true,
        runs: snap.docs.map(item => ({
          id: item.id,
          ...item.data()
        }))
      });
    } catch (error) {
      next(error);
    }
  }
);

app.get(
  "/api/admin/automation-reports",
  authenticate,
  requireAdmin,
  async (req, res, next) => {
    try {
      const snap = await db.collection("automationReports")
        .orderBy("date", "desc")
        .limit(30)
        .get();

      res.json({
        success: true,
        reports: snap.docs.map(item => ({
          id: item.id,
          ...item.data()
        }))
      });
    } catch (error) {
      next(error);
    }
  }
);

/* ---------------- ERROR HANDLING ---------------- */

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Endpoint not found."
  });
});

app.use((error, req, res, next) => {
  console.error("Server error:", error.message);

  if (res.headersSent) return next(error);

  res.status(500).json({
    success: false,
    message: "Internal server error."
  });
});

app.listen(PORT, () => {
  console.log("BUYZO Backend running on port " + PORT);
});
