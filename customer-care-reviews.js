
module.exports = function registerCustomerCareReviewRoutes({
  app,
  db,
  admin,
  authenticate,
  requireAdmin
}) {
  // Customer submits one review for a completed call.
  app.post(
    "/api/customer-care/reviews",
    authenticate,
    async (req, res) => {
      try {
        const callId = String(req.body?.callId || "").trim();
        const rating = Number(req.body?.rating);
        const note = String(req.body?.note || "").trim();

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
            message: "Valid call ID, rating and note are required."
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

          const existingReview = await transaction.get(reviewRef);

          if (existingReview.exists) {
            const error = new Error("You have already reviewed this call.");
            error.status = 409;
            throw error;
          }

          transaction.create(reviewRef, {
            callId,
            customerUid: req.user.uid,
            employeeUid: call.employeeUid || "",
            employeeName: call.employeeName || "",
            rating,
            note,
            createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
        });

        res.status(201).json({
          success: true,
          message: "Thank you! Your review has been submitted."
        });

      } catch (error) {
        res.status(error.status || 500).json({
          success: false,
          message: error.status
            ? error.message
            : "Could not submit your review."
        });
      }
    }
  );

  // Admin views customer reviews.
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
};
