
"use strict";

module.exports = function registerCustomerCareCallRoutes({
  app,
  db,
  admin,
  authenticate,
  requireAdmin,
  requireCustomerCareStaff
}) {
  const CALLS = "customerCareCalls";
  const STAFF = "customerCareStaff";
  const route = fn => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

  const now = () => admin.firestore.FieldValue.serverTimestamp();

  function fail(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }

  async function getLinkedAdmin(staffUid) {
    const snap = await db.collection(STAFF).doc(staffUid).get();

    if (!snap.exists || snap.data().active !== true) {
      fail("Employee account unavailable.", 403);
    }

    const adminUid = snap.data().createdBy;
    if (!adminUid) fail("Employee is not linked to an Admin.", 403);

    const adminSnap = await db.collection("admins").doc(adminUid).get();
    if (!adminSnap.exists || adminSnap.data().role !== "admin") {
      fail("Linked Admin not found.", 403);
    }

    return adminUid;
  }

  async function getCall(callId, uid) {
    const ref = db.collection(CALLS).doc(callId);
    const snap = await ref.get();

    if (!snap.exists) fail("Call not found.", 404);

    const call = snap.data();
    if (call.callerUid !== uid && call.receiverUid !== uid) {
      fail("You are not a participant in this call.", 403);
    }

    if (call.expiresAt && call.expiresAt.toMillis() < Date.now() &&
        ["ringing", "accepted"].includes(call.status)) {
      await ref.update({
        status: "missed",
        endedAt: now(),
        endReason: "timeout"
      });
      call.status = "missed";
    }

    return { ref, call };
  }

  async function createCall(callerUid, callerRole, receiverUid, offer) {
    if (!offer || offer.type !== "offer" ||
        typeof offer.sdp !== "string" || offer.sdp.length > 50000) {
      fail("A valid audio call offer is required.");
    }

    const receiverSnap = await db.collection(STAFF).doc(receiverUid).get();
    if (!receiverSnap.exists || receiverSnap.data().active !== true) {
      fail("Employee is unavailable.", 404);
    }

    if (receiverSnap.data().availability !== "online") {
      fail("Employee is currently offline.", 409);
    }

    const active = await db.collection(CALLS)
      .where("receiverUid", "==", receiverUid)
      .where("status", "in", ["ringing", "accepted"])
      .limit(1)
      .get();

    if (!active.empty) fail("Employee is already on another call.", 409);

    const ref = db.collection(CALLS).doc();
    await ref.set({
      callerUid,
      callerRole,
      receiverUid,
      receiverRole: "employee",
      offer,
      answer: null,
      status: "ringing",
      createdAt: now(),
      updatedAt: now(),
      expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 45000)
    });

    return { callId: ref.id, status: "ringing" };
  }

  // Admin starts a call to one employee.
  app.post(
    "/api/admin/customer-care/calls/:staffUid",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const result = await createCall(
        req.user.uid,
        "admin",
        req.params.staffUid,
        req.body?.offer
      );
      res.status(201).json({ success: true, ...result });
    })
  );

  // Employee starts a call to their linked Admin.
  app.post(
    "/api/customer-care/calls",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const adminUid = await getLinkedAdmin(req.user.uid);
      const offer = req.body?.offer;

      if (!offer || offer.type !== "offer" ||
          typeof offer.sdp !== "string" || offer.sdp.length > 50000) {
        fail("A valid audio call offer is required.");
      }

      const active = await db.collection(CALLS)
        .where("receiverUid", "==", adminUid)
        .where("status", "in", ["ringing", "accepted"])
        .limit(1)
        .get();

      if (!active.empty) fail("Admin is already on another call.", 409);

      const ref = db.collection(CALLS).doc();
      await ref.set({
        callerUid: req.user.uid,
        callerRole: "employee",
        receiverUid: adminUid,
        receiverRole: "admin",
        offer,
        answer: null,
        status: "ringing",
        createdAt: now(),
        updatedAt: now(),
        expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + 45000)
      });

      res.status(201).json({
        success: true,
        callId: ref.id,
        status: "ringing"
      });
    })
  );

  // Incoming calls for an employee.
  app.get(
    "/api/customer-care/calls/incoming",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const snap = await db.collection(CALLS)
        .where("receiverUid", "==", req.user.uid)
        .where("status", "==", "ringing")
        .limit(5)
        .get();

      const calls = [];
      for (const doc of snap.docs) {
        const data = doc.data();
        if (data.expiresAt?.toMillis() > Date.now()) {
          calls.push({
            callId: doc.id,
            callerRole: data.callerRole,
            offer: data.offer,
            createdAt: data.createdAt
          });
        } else {
          await doc.ref.update({
            status: "missed",
            endedAt: now(),
            endReason: "timeout"
          });
        }
      }

      res.json({ success: true, calls });
    })
  );

  // Incoming calls for Admin.
  app.get(
    "/api/admin/customer-care/calls/incoming",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const snap = await db.collection(CALLS)
        .where("receiverUid", "==", req.user.uid)
        .where("status", "==", "ringing")
        .limit(5)
        .get();

      const calls = [];
      for (const doc of snap.docs) {
        const data = doc.data();
        if (data.expiresAt?.toMillis() > Date.now()) {
          calls.push({
            callId: doc.id,
            callerRole: data.callerRole,
            offer: data.offer
          });
        } else {
          await doc.ref.update({
            status: "missed",
            endedAt: now(),
            endReason: "timeout"
          });
        }
      }

      res.json({ success: true, calls });
    })
  );

  // Get current call status and remote SDP answer.
  app.get(
    "/api/customer-care/calls/:callId",
    authenticate,
    route(async (req, res) => {
      const { call } = await getCall(req.params.callId, req.user.uid);
      res.json({
        success: true,
        status: call.status,
        answer: call.answer || null,
        endReason: call.endReason || ""
      });
    })
  );

  app.get(
    "/api/admin/customer-care/calls/:callId",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const { call } = await getCall(req.params.callId, req.user.uid);
      res.json({
        success: true,
        status: call.status,
        answer: call.answer || null,
        endReason: call.endReason || ""
      });
    })
  );

  // Receiver accepts the call and sends its SDP answer.
  async function acceptCall(req, res, role) {
    const { ref, call } = await getCall(req.params.callId, req.user.uid);

    if (call.receiverUid !== req.user.uid || call.status !== "ringing") {
      fail("This call is no longer available.", 409);
    }

    const answer = req.body?.answer;
    if (!answer || answer.type !== "answer" ||
        typeof answer.sdp !== "string" || answer.sdp.length > 50000) {
      fail("A valid call answer is required.");
    }

    await ref.update({
      answer,
      status: "accepted",
      acceptedAt: now(),
      updatedAt: now()
    });

    res.json({ success: true, status: "accepted" });
  }

  app.post(
    "/api/customer-care/calls/:callId/accept",
    authenticate,
    requireCustomerCareStaff,
    route((req, res) => acceptCall(req, res, "employee"))
  );

  app.post(
    "/api/admin/customer-care/calls/:callId/accept",
    authenticate,
    requireAdmin,
    route((req, res) => acceptCall(req, res, "admin"))
  );

  // Reject or end a call.
  async function closeCall(req, res) {
    const { ref, call } = await getCall(req.params.callId, req.user.uid);
    const action = req.body?.action;

    if (!["reject", "end"].includes(action)) {
      fail("Invalid call action.");
    }

    if (call.status === "ended" || call.status === "rejected" ||
        call.status === "missed") {
      return res.json({ success: true, status: call.status });
    }

    await ref.update({
      status: action === "reject" ? "rejected" : "ended",
      endReason: action,
      endedBy: req.user.uid,
      endedAt: now(),
      updatedAt: now()
    });

    res.json({
      success: true,
      status: action === "reject" ? "rejected" : "ended"
    });
  }

  app.post(
    "/api/customer-care/calls/:callId/close",
    authenticate,
    requireCustomerCareStaff,
    route(closeCall)
  );

  app.post(
    "/api/admin/customer-care/calls/:callId/close",
    authenticate,
    requireAdmin,
    route(closeCall)
  );

  // Exchange ICE candidates through authenticated signaling.
  async function addCandidate(req, res) {
    const { ref } = await getCall(req.params.callId, req.user.uid);
    const candidate = req.body?.candidate;

    if (!candidate || typeof candidate.candidate !== "string" ||
        candidate.candidate.length > 5000) {
      fail("Invalid ICE candidate.");
    }

    await ref.collection("candidates").add({
      uid: req.user.uid,
      candidate,
      createdAt: now()
    });

    res.status(201).json({ success: true });
  }

  async function listCandidates(req, res) {
    const { ref } = await getCall(req.params.callId, req.user.uid);
    const snap = await ref.collection("candidates")
      .orderBy("createdAt", "asc")
      .limit(150)
      .get();

    res.json({
      success: true,
      candidates: snap.docs
        .filter(doc => doc.data().uid !== req.user.uid)
        .map(doc => ({ id: doc.id, candidate: doc.data().candidate }))
    });
  }

  for (const prefix of [
    "/api/customer-care/calls",
    "/api/admin/customer-care/calls"
  ]) {
    app.post(
      `${prefix}/:callId/candidates`,
      authenticate,
      route(addCandidate)
    );
    app.get(
      `${prefix}/:callId/candidates`,
      authenticate,
      route(listCandidates)
    );
  }

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status) {
      return res.status(error.status).json({
        success: false,
        message: error.message
      });
    }
    next(error);
  });
};
