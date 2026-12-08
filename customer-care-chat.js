
"use strict";

module.exports = function registerCustomerCareChatRoutes({
  app,
  db,
  admin,
  authenticate,
  requireAdmin,
  requireCustomerCareStaff
}) {
  const STAFF = "customerCareStaff";
  const CHATS = "customerCareChats";
  const MAX_MESSAGE_LENGTH = 2000;

  const route = handler => (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

  const clean = value =>
    typeof value === "string" ? value.trim() : "";

  function fail(message, status) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }

  function chatId(adminUid, staffUid) {
    return adminUid + "__" + staffUid;
  }

  async function getStaffForAdmin(adminUid, staffUid) {
    const ref = db.collection(STAFF).doc(staffUid);
    const snap = await ref.get();

    if (!snap.exists) {
      fail("Employee not found.", 404);
    }

    const staff = snap.data();
    let chatAdminUid = staff.createdBy || adminUid;

    // Only legacy records without an owner are linked.
    // Existing ownership is never changed.
    if (!staff.createdBy) {
      await ref.update({
        createdBy: adminUid,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      staff.createdBy = adminUid;
      chatAdminUid = adminUid;
    }

    return {
      ref,
      staff,
      chatAdminUid
    };
  }

  async function getStaffAdmin(staffUid) {
    const snap = await db.collection(STAFF)
      .doc(staffUid)
      .get();

    if (!snap.exists) {
      fail("Employee not found.", 404);
    }

    const staff = snap.data();

    if (!staff.createdBy) {
      fail("Employee is not linked to an Admin yet.", 403);
    }

    const adminSnap = await db.collection("admins")
      .doc(staff.createdBy)
      .get();

    if (!adminSnap.exists || adminSnap.data().role !== "admin") {
      fail("Linked Admin account not found.", 403);
    }

    return staff.createdBy;
  }

  async function sendMessage(
    adminUid,
    staffUid,
    senderUid,
    senderRole,
    message
  ) {
    const text = clean(message);

    if (!text || text.length > MAX_MESSAGE_LENGTH) {
      fail("Message must contain 1–2000 characters.", 400);
    }

    const id = chatId(adminUid, staffUid);
    const chatRef = db.collection(CHATS).doc(id);
    const messageRef = chatRef.collection("messages").doc();

    const batch = db.batch();
    const now = admin.firestore.FieldValue.serverTimestamp();

    batch.set(messageRef, {
      senderUid,
      senderRole,
      text,
      readBy: [senderUid],
      createdAt: now
    });

    batch.set(chatRef, {
      adminUid,
      staffUid,
      lastMessage: text,
      lastSenderUid: senderUid,
      lastMessageAt: now,
      updatedAt: now,
      ...(senderRole === "admin"
        ? {
            unreadStaff:
              admin.firestore.FieldValue.increment(1)
          }
        : {
            unreadAdmin:
              admin.firestore.FieldValue.increment(1)
          })
    }, { merge: true });

    await batch.commit();

    return {
      success: true,
      message: "Message sent."
    };
  }

  async function getMessages(
    adminUid,
    staffUid,
    readerUid,
    readerRole
  ) {
    const ref = db.collection(CHATS)
      .doc(chatId(adminUid, staffUid));

    const snap = await ref.collection("messages")
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();

    const batch = db.batch();
    let changed = false;

    snap.docs.forEach(doc => {
      const data = doc.data();

      if (
        data.senderUid !== readerUid &&
        !(data.readBy || []).includes(readerUid)
      ) {
        batch.update(doc.ref, {
          readBy: admin.firestore.FieldValue.arrayUnion(readerUid)
        });

        changed = true;
      }
    });

    if (changed) {
      batch.set(ref, {
        ...(readerRole === "admin"
          ? { unreadAdmin: 0 }
          : { unreadStaff: 0 }),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });

      await batch.commit();
    }

    return snap.docs.reverse().map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
  }

  // ADMIN: Show all employees, including offline and employees
  // created by another Admin. Never change existing ownership.
  app.get(
    "/api/admin/customer-care/chat",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const staffSnap = await db.collection(STAFF)
        .limit(200)
        .get();

      const employees = [];

      for (const doc of staffSnap.docs) {
        const staff = doc.data();

        let chatAdminUid = staff.createdBy || req.user.uid;

        // Link only legacy records with no createdBy.
        if (!staff.createdBy) {
          await doc.ref.update({
            createdBy: req.user.uid,
            updatedAt:
              admin.firestore.FieldValue.serverTimestamp()
          });

          chatAdminUid = req.user.uid;
        }

        const chatSnap = await db.collection(CHATS)
          .doc(chatId(chatAdminUid, doc.id))
          .get();

        const chat = chatSnap.exists ? chatSnap.data() : {};

        employees.push({
          uid: doc.id,
          name: staff.name || "",
          active: staff.active === true,
          availability:
            staff.availability === "online"
              ? "online"
              : "offline",
          lastMessage: chat.lastMessage || "",
          lastSenderUid: chat.lastSenderUid || "",
          unreadCount: Number(chat.unreadAdmin || 0),
          lastMessageAt: chat.lastMessageAt || null
        });
      }

      employees.sort((a, b) => {
        const at = a.lastMessageAt?.toMillis?.() || 0;
        const bt = b.lastMessageAt?.toMillis?.() || 0;
        return bt - at;
      });

      res.json({
        success: true,
        employees
      });
    })
  );

  // ADMIN: Read employee conversation.
  app.get(
    "/api/admin/customer-care/chat/:staffUid/messages",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const { staff, chatAdminUid } = await getStaffForAdmin(
        req.user.uid,
        req.params.staffUid
      );

      const messages = await getMessages(
        chatAdminUid,
        req.params.staffUid,
        req.user.uid,
        "admin"
      );

      res.json({
        success: true,
        employee: {
          uid: req.params.staffUid,
          name: staff.name || ""
        },
        messages
      });
    })
  );

  // ADMIN: Send employee message.
  app.post(
    "/api/admin/customer-care/chat/:staffUid/messages",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const { chatAdminUid } = await getStaffForAdmin(
        req.user.uid,
        req.params.staffUid
      );

      const result = await sendMessage(
        chatAdminUid,
        req.params.staffUid,
        req.user.uid,
        "admin",
        req.body?.text
      );

      res.status(201).json(result);
    })
  );

  // EMPLOYEE: Read Admin conversation.
  app.get(
    "/api/customer-care/chat/messages",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const adminUid = await getStaffAdmin(req.user.uid);

      const messages = await getMessages(
        adminUid,
        req.user.uid,
        req.user.uid,
        "employee"
      );

      res.json({
        success: true,
        messages
      });
    })
  );

  // EMPLOYEE: Send Admin message.
  app.post(
    "/api/customer-care/chat/messages",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const adminUid = await getStaffAdmin(req.user.uid);

      const result = await sendMessage(
        adminUid,
        req.user.uid,
        req.user.uid,
        "employee",
        req.body?.text
      );

      res.status(201).json(result);
    })
  );
};
