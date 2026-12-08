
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
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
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

app.get("/health", (req, res) => {
  res.json({
    success: true,
    service: "BUYZO Backend",
    status: "running",
    firebase: firebaseReady ? "connected" : "not_configured"
  });
});

async function authenticate(req, res, next) {
  try {
    if (!firebaseReady) {
      return res.status(503).json({ success: false, message: "Firebase not configured." });
    }
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) {
      return res.status(401).json({ success: false, message: "Authentication required." });
    }
    req.user = await admin.auth().verifyIdToken(token, true);
    next();
  } catch (error) {
    res.status(401).json({ success: false, message: "Invalid or expired login session." });
  }
}

async function requireAdmin(req, res, next) {
  try {
    const snap = await db.collection("admins").doc(req.user.uid).get();
    if (!snap.exists || snap.data().role !== "admin") {
      return res.status(403).json({ success: false, message: "Admin access denied." });
    }
    next();
  } catch (error) {
    next(error);
  }
}

app.get("/api/admin/verify", authenticate, requireAdmin, (req, res) => {
  res.json({ success: true, uid: req.user.uid, role: "admin" });
});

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
  return { task: "health_check", status: "success", firebase: firebaseReady };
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
      return res.status(503).json({ success: false, message: "Firebase not configured." });
    }
    if (!configured || typeof supplied !== "string") {
      return res.status(401).json({ success: false, message: "Automation authorization required." });
    }

    const a = Buffer.from(configured);
    const b = Buffer.from(supplied);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ success: false, message: "Invalid automation authorization." });
    }

    let result;
    if (req.body?.task === "health_check") result = await runHealthCheck();
    else if (req.body?.task === "daily_summary") result = await runDailySummary();
    else return res.status(400).json({ success: false, message: "Unknown automation task." });

    res.json({ success: true, result });
  } catch (error) {
    console.error("Automation failed:", error.message);
    res.status(500).json({ success: false, message: "Automation task failed." });
  }
});

app.get("/api/admin/status", authenticate, requireAdmin, (req, res) => {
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
});

app.get("/api/admin/automation-runs", authenticate, requireAdmin, async (req, res, next) => {
  try {
    const snap = await db.collection("automationRuns")
      .orderBy("executedAt", "desc")
      .limit(20)
      .get();

    res.json({
      success: true,
      runs: snap.docs.map(item => ({ id: item.id, ...item.data() }))
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/automation-reports", authenticate, requireAdmin, async (req, res, next) => {
  try {
    const snap = await db.collection("automationReports")
      .orderBy("date", "desc")
      .limit(30)
      .get();

    res.json({
      success: true,
      reports: snap.docs.map(item => ({ id: item.id, ...item.data() }))
    });
  } catch (error) {
    next(error);
  }
});

app.use((req, res) => {
  res.status(404).json({ success: false, message: "Endpoint not found." });
});

app.use((error, req, res, next) => {
  console.error("Server error:", error.message);
  if (res.headersSent) return next(error);
  res.status(500).json({ success: false, message: "Internal server error." });
});

app.listen(PORT, () => {
  console.log(`BUYZO Backend running on port ${PORT}`);
});
