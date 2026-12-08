
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const admin = require("firebase-admin");
const crypto = require("crypto");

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

app.use(express.json({ limit: "1mb" }));

app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  standardHeaders: "draft-8",
  legacyHeaders: false
}));

// Firebase Admin initialization
try {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (raw) {
    const serviceAccount = JSON.parse(raw);

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });

    db = admin.firestore();
    firebaseReady = true;
    console.log("Firebase Admin connected.");
  } else {
    console.warn("Firebase credentials not configured.");
  }
} catch (error) {
  console.error("Firebase initialization failed:", error.message);
}

// Health check
app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "BUYZO Backend",
    status: "running",
    firebase: firebaseReady ? "connected" : "not_configured"
  });
});

// Authentication middleware
async function authenticate(req, res, next) {
  try {
    if (!firebaseReady) {
      return res.status(503).json({
        success: false,
        message: "Firebase backend is not configured."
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
    return res.status(401).json({
      success: false,
      message: "Invalid or expired login session."
    });
  }
}

// Admin authorization middleware
async function requireAdmin(req, res, next) {
  try {
    const adminDoc = await db
      .collection("admins")
      .doc(req.user.uid)
      .get();

    if (!adminDoc.exists || adminDoc.data().role !== "admin") {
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

// Verify logged-in admin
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

// India date helper
function getIndiaDateKey() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());

  return parts;
}

// Automation task: system health check
async function runHealthCheck() {
  const result = {
    task: "health_check",
    status: "success",
    backend: "running",
    firebase: firebaseReady,
    executedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  await db.collection("automationRuns").add(result);

  return {
    task: "health_check",
    status: "success",
    firebase: firebaseReady
  };
}

// Automation task: daily summary
async function runDailySummary() {
  const [ordersSnapshot, productsSnapshot] = await Promise.all([
    db.collection("orders").count().get(),
    db.collection("products").count().get()
  ]);

  const dateKey = getIndiaDateKey();

  const report = {
    date: dateKey,
    orderCount: ordersSnapshot.data().count,
    productCount: productsSnapshot.data().count,
    generatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  await db.collection("automationReports")
    .doc("daily-" + dateKey)
    .set(report, { merge: true });

  await db.collection("automationRuns").add({
    task: "daily_summary",
    status: "success",
    date: dateKey,
    orderCount: report.orderCount,
    productCount: report.productCount,
    executedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return {
    task: "daily_summary",
    status: "success",
    date: dateKey,
    orderCount: report.orderCount,
    productCount: report.productCount
  };
}

// Secure scheduled automation endpoint
app.post("/api/automation/run", async (req, res) => {
  try {
    if (!firebaseReady) {
      return res.status(503).json({
        success: false,
        message: "Firebase is not configured."
      });
    }

    const configuredSecret = process.env.CRON_SECRET;
    const suppliedSecret = req.headers["x-automation-secret"];

    if (!configuredSecret || typeof suppliedSecret !== "string") {
      return res.status(401).json({
        success: false,
        message: "Automation authorization required."
      });
    }

    const expected = Buffer.from(configuredSecret);
    const received = Buffer.from(suppliedSecret);

    if (
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received)
    ) {
      return res.status(401).json({
        success: false,
        message: "Invalid automation authorization."
      });
    }

    const task = req.body?.task;

    let result;

    if (task === "health_check") {
      result = await runHealthCheck();
    } else if (task === "daily_summary") {
      result = await runDailySummary();
    } else {
      return res.status(400).json({
        success: false,
        message: "Unknown automation task."
      });
    }

    return res.json({
      success: true,
      result
    });

  } catch (error) {
    console.error("Automation failed:", error.message);

    return res.status(500).json({
      success: false,
      message: "Automation task failed."
    });
  }
});

// Backend automation readiness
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
        automationFramework: "ready",
        supplierIntegrations: "awaiting_authorized_api",
        paymentIntegration: "not_configured",
        scheduledTasks: "awaiting_github_actions_setup",
        orderManagement: "manual"
      }
    });
  }
);

// Recent automation history
app.get(
  "/api/admin/automation-runs",
  authenticate,
  requireAdmin,
  async (req, res, next) => {
    try {
      const snapshot = await db.collection("automationRuns")
        .orderBy("executedAt", "desc")
        .limit(20)
        .get();

      res.json({
        success: true,
        runs: snapshot.docs.map(doc => ({
          id: doc.id,
          ...doc.data()
        }))
      });
    } catch (error) {
      next(error);
    }
  }
);

// Not found
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Endpoint not found."
  });
});

// Central error handler
app.use((error, req, res, next) => {
  console.error("Server error:", error.message);

  if (res.headersSent) return next(error);

  res.status(500).json({
    success: false,
    message: "Internal server error."
  });
});

app.listen(PORT, () => {
  console.log(`BUYZO Backend running on port ${PORT}`);
});
