
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const admin = require("firebase-admin");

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
        supplierIntegrations: "awaiting_authorized_api",
        paymentIntegration: "not_configured",
        scheduledTasks: "not_configured"
      }
    });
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
