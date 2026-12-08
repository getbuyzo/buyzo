
"use strict";

module.exports = function registerCustomerCareTaskRoutes({
  app,
  db,
  admin,
  authenticate,
  requireAdmin,
  requireCustomerCareStaff,
  getStaffOnlineStatus
}) {
  const OFFER_SECONDS = 30;
  const TASKS = "customerCareTasks";
  const STAFF = "customerCareStaff";

  const SCRIPTS = {
    order_confirmation: {
      title: "Order Confirmation Call",
      steps: [
        "Customer-এর নাম ও Order ID নিশ্চিত করুন।",
        "অর্ডারের পণ্য ও পরিমাণ জানান।",
        "মোট মূল্য এবং Payment Status নিশ্চিত করুন।",
        "Delivery Address ও PIN Code যাচাই করুন।",
        "Customer-এর সম্মতি নিন।"
      ]
    },
    cancellation_request: {
      title: "Order Cancellation Request",
      steps: [
        "Customer-এর নাম ও Order ID নিশ্চিত করুন।",
        "Cancellation-এর কারণ জিজ্ঞাসা করুন।",
        "অর্ডারের বর্তমান Status যাচাই করুন।",
        "Cancellation Admin-এর অনুমোদনসাপেক্ষে হবে জানান।"
      ]
    },
    refund_request: {
      title: "Refund Request",
      steps: [
        "Customer-এর নাম ও Order ID নিশ্চিত করুন।",
        "Refund-এর কারণ জিজ্ঞাসা করুন।",
        "Payment Status যাচাই করুন।",
        "Refund Request Admin-এর কাছে পাঠানো হবে জানান।"
      ]
    },
    return_request: {
      title: "Return Request",
      steps: [
        "Customer-এর নাম ও Order ID নিশ্চিত করুন।",
        "কোন পণ্য Return করতে চান জিজ্ঞাসা করুন।",
        "Return-এর কারণ জিজ্ঞাসা করুন।",
        "Request Admin-এর কাছে পাঠানো হবে জানান।"
      ]
    },
    customer_callback: {
      title: "Customer Callback Request",
      steps: [
        "Customer-এর নাম নিশ্চিত করুন।",
        "কোন বিষয়ে Callback চেয়েছেন জিজ্ঞাসা করুন।",
        "সুবিধাজনক সময় জেনে নিন।",
        "প্রয়োজনীয় তথ্য নোট করুন।"
      ]
    },
    general_support: {
      title: "General Customer Support",
      steps: [
        "Customer-এর সমস্যা মনোযোগ দিয়ে শুনুন।",
        "প্রয়োজনে Order ID সংগ্রহ করুন।",
        "সমস্যার বিস্তারিত নোট করুন।",
        "Admin-এর সাহায্য প্রয়োজন হলে Escalate করুন।"
      ]
    }
  };

  const fieldTime = () =>
    admin.firestore.FieldValue.serverTimestamp();

  function clean(value, max = 500) {
    return typeof value === "string"
      ? value.trim().slice(0, max)
      : "";
  }

  function errorWithStatus(message, status) {
    const error = new Error(message);
    error.status = status;
    return error;
  }

  function route(handler) {
    return (req, res, next) => {
      Promise.resolve(handler(req, res, next)).catch(next);
    };
  }

  function viewTask(doc) {
    const d = doc.data();

    return {
      id: doc.id,
      type: d.type,
      title: d.title,
      status: d.status,
      orderId: d.orderId || "",
      customerName: d.customerName || "",
      details: d.details || "",
      script: d.script || [],
      assignedEmployeeUid: d.assignedEmployeeUid || "",
      assignedEmployeeName: d.assignedEmployeeName || "",
      createdAt: d.createdAt || null,
      offerExpiresAt: d.offerExpiresAt || null,
      acceptedAt: d.acceptedAt || null,
      startedAt: d.startedAt || null,
      completedAt: d.completedAt || null,
      resultNote: d.resultNote || ""
    };
  }

  async function releaseExpiredOffers() {
    const snapshot = await db.collection(TASKS)
      .where("status", "==", "offered")
      .limit(100)
      .get();

    for (const taskDoc of snapshot.docs) {
      const taskRef = taskDoc.ref;
      const initial = taskDoc.data();

      const expiry = initial.offerExpiresAt?.toMillis
        ? initial.offerExpiresAt.toMillis()
        : 0;

      if (!expiry || expiry > Date.now()) continue;

      await db.runTransaction(async tx => {
        const currentSnap = await tx.get(taskRef);

        if (!currentSnap.exists) return;

        const current = currentSnap.data();

        if (current.status !== "offered") return;

        const currentExpiry = current.offerExpiresAt?.toMillis
          ? current.offerExpiresAt.toMillis()
          : 0;

        if (currentExpiry > Date.now()) return;

        let staffRef = null;
        let staffSnap = null;

        if (current.assignedEmployeeUid) {
          staffRef = db.collection(STAFF)
            .doc(current.assignedEmployeeUid);

          staffSnap = await tx.get(staffRef);
        }

        tx.update(taskRef, {
          status: "queued",
          assignedEmployeeUid: null,
          assignedEmployeeName: null,
          offerExpiresAt: null,
          reassignedAt: fieldTime(),
          updatedAt: fieldTime()
        });

        if (
          staffSnap &&
          staffSnap.exists &&
          staffSnap.data().activeTaskId === taskRef.id
        ) {
          tx.update(staffRef, {
            activeTaskId: null,
            updatedAt: fieldTime()
          });
        }
      });
    }
  }

  async function dispatchQueuedTasks() {
    if (!db) return;

    await releaseExpiredOffers();

    // Single-field queries avoid composite-index dependency.
    const [tasksSnap, staffSnap] = await Promise.all([
      db.collection(TASKS)
        .where("status", "==", "queued")
        .limit(50)
        .get(),

      db.collection(STAFF)
        .where("active", "==", true)
        .limit(100)
        .get()
    ]);

    if (tasksSnap.empty || staffSnap.empty) return;

    const queuedTasks = tasksSnap.docs.slice().sort((a, b) => {
      const aTime = a.data().createdAt?.toMillis
        ? a.data().createdAt.toMillis()
        : 0;

      const bTime = b.data().createdAt?.toMillis
        ? b.data().createdAt.toMillis()
        : 0;

      return aTime - bTime;
    });

    const employees = staffSnap.docs
      .map(doc => ({
        uid: doc.id,
        ref: doc.ref,
        data: doc.data()
      }))
      .filter(e =>
        e.data.availability === "online" &&
        getStaffOnlineStatus(e.data) &&
        !e.data.activeTaskId
      )
      .sort((a, b) => {
        const aTime = a.data.lastAssignedAt?.toMillis
          ? a.data.lastAssignedAt.toMillis()
          : 0;

        const bTime = b.data.lastAssignedAt?.toMillis
          ? b.data.lastAssignedAt.toMillis()
          : 0;

        return aTime - bTime;
      });

    let index = 0;

    for (const taskDoc of queuedTasks) {
      if (index >= employees.length) break;

      const employee = employees[index++];
      const taskRef = taskDoc.ref;

      await db.runTransaction(async tx => {
        const [latestTask, latestStaff] = await Promise.all([
          tx.get(taskRef),
          tx.get(employee.ref)
        ]);

        if (!latestTask.exists || !latestStaff.exists) return;

        const task = latestTask.data();
        const staff = latestStaff.data();

        if (
          task.status !== "queued" ||
          staff.active !== true ||
          staff.availability !== "online" ||
          staff.activeTaskId ||
          !getStaffOnlineStatus(staff)
        ) return;

        tx.update(taskRef, {
          status: "offered",
          assignedEmployeeUid: employee.uid,
          assignedEmployeeName: staff.name || "",
          offeredAt: fieldTime(),
          offerExpiresAt: admin.firestore.Timestamp.fromMillis(
            Date.now() + OFFER_SECONDS * 1000
          ),
          updatedAt: fieldTime()
        });

        tx.update(employee.ref, {
          activeTaskId: taskRef.id,
          lastAssignedAt: fieldTime(),
          updatedAt: fieldTime()
        });
      });
    }
  }

  // Dispatch failure will not fail task creation.
  async function safeDispatchQueuedTasks() {
    try {
      await dispatchQueuedTasks();
    } catch (error) {
      console.error(
        "Customer Care task dispatch failed:",
        error
      );
    }
  }

  // ADMIN: Create Task
  app.post(
    "/api/admin/customer-care/tasks",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const type = clean(req.body?.type, 60);
      const orderId = clean(req.body?.orderId, 150);
      const details = clean(req.body?.details, 2000);

      let customerName = clean(req.body?.customerName, 100);
      let customerUid = clean(req.body?.customerUid, 150);

      if (!SCRIPTS[type]) {
        return res.status(400).json({
          success: false,
          message: "Invalid task type."
        });
      }

      if (orderId) {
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

        customerName ||= order.customerName || "";
        customerUid ||= order.userId || "";
      }

      const taskRef = await db.collection(TASKS).add({
        type,
        title: SCRIPTS[type].title,
        script: SCRIPTS[type].steps,
        orderId,
        customerName,
        customerUid,
        details,
        status: "queued",
        assignedEmployeeUid: null,
        assignedEmployeeName: null,
        offerExpiresAt: null,
        createdAt: fieldTime(),
        createdBy: req.user.uid,
        updatedAt: fieldTime()
      });

      await safeDispatchQueuedTasks();

      const saved = await taskRef.get();

      res.status(201).json({
        success: true,
        message: "Task created successfully.",
        task: viewTask(saved)
      });
    })
  );

  // ADMIN: List Tasks
  app.get(
    "/api/admin/customer-care/tasks",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      await safeDispatchQueuedTasks();

      const snapshot = await db.collection(TASKS)
        .orderBy("createdAt", "desc")
        .limit(100)
        .get();

      res.json({
        success: true,
        tasks: snapshot.docs.map(viewTask)
      });
    })
  );

  // ADMIN: Cancel Task
  app.post(
    "/api/admin/customer-care/tasks/:taskId/cancel",
    authenticate,
    requireAdmin,
    route(async (req, res) => {
      const taskRef = db.collection(TASKS)
        .doc(req.params.taskId);

      await db.runTransaction(async tx => {
        const taskSnap = await tx.get(taskRef);

        if (!taskSnap.exists) {
          throw errorWithStatus("Task not found.", 404);
        }

        const task = taskSnap.data();

        if (["completed", "cancelled"].includes(task.status)) {
          throw errorWithStatus("Task is already closed.", 409);
        }

        let staffRef = null;
        let staffSnap = null;

        if (task.assignedEmployeeUid) {
          staffRef = db.collection(STAFF)
            .doc(task.assignedEmployeeUid);

          staffSnap = await tx.get(staffRef);
        }

        tx.update(taskRef, {
          status: "cancelled",
          cancelledAt: fieldTime(),
          cancelledBy: req.user.uid,
          updatedAt: fieldTime()
        });

        if (
          staffSnap &&
          staffSnap.exists &&
          staffSnap.data().activeTaskId === taskRef.id
        ) {
          tx.update(staffRef, {
            activeTaskId: null,
            updatedAt: fieldTime()
          });
        }
      });

      await safeDispatchQueuedTasks();

      res.json({
        success: true,
        message: "Task cancelled."
      });
    })
  );

  // EMPLOYEE: Current Task
  app.get(
    "/api/customer-care/tasks/current",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      await safeDispatchQueuedTasks();

      const staffSnap = await db.collection(STAFF)
        .doc(req.user.uid)
        .get();

      const activeTaskId = staffSnap.data()?.activeTaskId;

      if (!activeTaskId) {
        return res.json({
          success: true,
          task: null
        });
      }

      const taskSnap = await db.collection(TASKS)
        .doc(activeTaskId)
        .get();

      if (!taskSnap.exists) {
        return res.json({
          success: true,
          task: null
        });
      }

      const task = viewTask(taskSnap);

      if (
        task.assignedEmployeeUid !== req.user.uid ||
        !["offered", "accepted", "in_progress"].includes(task.status)
      ) {
        return res.json({
          success: true,
          task: null
        });
      }

      res.json({
        success: true,
        task
      });
    })
  );

  // EMPLOYEE: Accept Task
  app.post(
    "/api/customer-care/tasks/:taskId/accept",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const taskRef = db.collection(TASKS)
        .doc(req.params.taskId);

      const staffRef = db.collection(STAFF)
        .doc(req.user.uid);

      await db.runTransaction(async tx => {
        const [taskSnap, staffSnap] = await Promise.all([
          tx.get(taskRef),
          tx.get(staffRef)
        ]);

        if (!taskSnap.exists || !staffSnap.exists) {
          throw errorWithStatus(
            "Task or employee not found.",
            404
          );
        }

        const task = taskSnap.data();
        const staff = staffSnap.data();

        const expiry = task.offerExpiresAt?.toMillis
          ? task.offerExpiresAt.toMillis()
          : 0;

        if (
          task.status !== "offered" ||
          task.assignedEmployeeUid !== req.user.uid ||
          expiry < Date.now() ||
          staff.activeTaskId !== taskRef.id
        ) {
          throw errorWithStatus(
            "Task offer expired or is no longer assigned to you.",
            409
          );
        }

        tx.update(taskRef, {
          status: "accepted",
          acceptedAt: fieldTime(),
          updatedAt: fieldTime()
        });
      });

      res.json({
        success: true,
        message: "Task accepted."
      });
    })
  );

  // EMPLOYEE: Decline Task
  app.post(
    "/api/customer-care/tasks/:taskId/decline",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const taskRef = db.collection(TASKS)
        .doc(req.params.taskId);

      const staffRef = db.collection(STAFF)
        .doc(req.user.uid);

      await db.runTransaction(async tx => {
        const [taskSnap, staffSnap] = await Promise.all([
          tx.get(taskRef),
          tx.get(staffRef)
        ]);

        if (!taskSnap.exists || !staffSnap.exists) {
          throw errorWithStatus(
            "Task or employee not found.",
            404
          );
        }

        const task = taskSnap.data();

        if (
          task.status !== "offered" ||
          task.assignedEmployeeUid !== req.user.uid
        ) {
          throw errorWithStatus(
            "Task is not assigned to you.",
            409
          );
        }

        tx.update(taskRef, {
          status: "queued",
          assignedEmployeeUid: null,
          assignedEmployeeName: null,
          offerExpiresAt: null,
          declinedBy: req.user.uid,
          declinedAt: fieldTime(),
          updatedAt: fieldTime()
        });

        if (staffSnap.data().activeTaskId === taskRef.id) {
          tx.update(staffRef, {
            activeTaskId: null,
            updatedAt: fieldTime()
          });
        }
      });

      await safeDispatchQueuedTasks();

      res.json({
        success: true,
        message: "Task declined."
      });
    })
  );

  // EMPLOYEE: Start Task
  app.post(
    "/api/customer-care/tasks/:taskId/start",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const taskRef = db.collection(TASKS)
        .doc(req.params.taskId);

      await db.runTransaction(async tx => {
        const taskSnap = await tx.get(taskRef);

        if (!taskSnap.exists) {
          throw errorWithStatus("Task not found.", 404);
        }

        const task = taskSnap.data();

        if (
          task.assignedEmployeeUid !== req.user.uid ||
          task.status !== "accepted"
        ) {
          throw errorWithStatus(
            "Accept the task before starting.",
            409
          );
        }

        tx.update(taskRef, {
          status: "in_progress",
          startedAt: fieldTime(),
          updatedAt: fieldTime()
        });
      });

      res.json({
        success: true,
        message: "Task started."
      });
    })
  );

  // EMPLOYEE: Complete Task
  app.post(
    "/api/customer-care/tasks/:taskId/complete",
    authenticate,
    requireCustomerCareStaff,
    route(async (req, res) => {
      const taskRef = db.collection(TASKS)
        .doc(req.params.taskId);

      const staffRef = db.collection(STAFF)
        .doc(req.user.uid);

      const resultNote = clean(req.body?.resultNote, 1000);

      await db.runTransaction(async tx => {
        const [taskSnap, staffSnap] = await Promise.all([
          tx.get(taskRef),
          tx.get(staffRef)
        ]);

        if (!taskSnap.exists || !staffSnap.exists) {
          throw errorWithStatus(
            "Task or employee not found.",
            404
          );
        }

        const task = taskSnap.data();

        if (
          task.assignedEmployeeUid !== req.user.uid ||
          !["accepted", "in_progress"].includes(task.status)
        ) {
          throw errorWithStatus(
            "Task cannot be completed.",
            409
          );
        }

        tx.update(taskRef, {
          status: "completed",
          resultNote,
          completedAt: fieldTime(),
          updatedAt: fieldTime()
        });

        if (staffSnap.data().activeTaskId === taskRef.id) {
          tx.update(staffRef, {
            activeTaskId: null,
            updatedAt: fieldTime()
          });
        }
      });

      await safeDispatchQueuedTasks();

      res.json({
        success: true,
        message: "Task completed."
      });
    })
  );
};
