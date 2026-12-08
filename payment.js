import { auth, BACKEND_URL } from "./firebase.js";

let paymentBusy = false;

function paymentMessage(message) {
  const el = document.getElementById("checkoutMessage");
  if (el) el.textContent = message;
}

async function loadCashfreeSDK() {
  if (window.Cashfree) return;

  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
    script.onload = resolve;
    script.onerror = () => reject(
      new Error("Cashfree SDK could not load.")
    );
    document.head.appendChild(script);
  });
}

window.checkout = function () {
  const user = auth.currentUser;

  if (!user) {
    alert("Please login first.");
    return;
  }

  const items = window.cartItems();

  if (!items.length) {
    alert("Your bag is empty.");
    return;
  }

  window.openModal("Secure Checkout", `
    <form id="checkoutForm">
      <p><b>Delivery Details</b></p>

      <label>Full Name</label>
      <input id="orderName" required maxlength="70"
        value="${String(user.displayName || "").replace(/["&<>]/g,"")}">

      <label>Mobile Number</label>
      <input id="orderPhone" required inputmode="numeric"
        maxlength="10" placeholder="10-digit mobile number">

      <label>Full Delivery Address</label>
      <textarea id="orderAddress" required maxlength="300"
        placeholder="House, street, area"></textarea>

      <label>PIN Code</label>
      <input id="orderPin" required inputmode="numeric"
        maxlength="6" placeholder="6-digit PIN">

      <label>Payment Method</label>
      <input value="Cashfree Secure Online Payment" disabled>

      <div class="total">
        <span>Order Total</span>
        <span>₹${window.cartTotal().toLocaleString("en-IN")}</span>
      </div>

      <div id="checkoutMessage" class="message"></div>

      <button class="btn full" id="placeOrderBtn" type="submit">
        PAY SECURELY
      </button>
    </form>

    <p class="notice">
      Sandbox payment testing only. No real customer order fulfilment
      is initiated.
    </p>
  `);

  document.getElementById("checkoutForm")
    .addEventListener("submit", async event => {
      event.preventDefault();

      if (paymentBusy) return;

      const name = document.getElementById("orderName").value.trim();
      const phone = document.getElementById("orderPhone").value.trim();
      const address = document.getElementById("orderAddress").value.trim();
      const pin = document.getElementById("orderPin").value.trim();

      if (!/^[6-9]\d{9}$/.test(phone)) {
        paymentMessage("Enter a valid 10-digit Indian mobile number.");
        return;
      }

      if (!/^\d{6}$/.test(pin)) {
        paymentMessage("Enter a valid 6-digit PIN code.");
        return;
      }

      const btn = document.getElementById("placeOrderBtn");
      paymentBusy = true;
      btn.disabled = true;
      btn.textContent = "CONNECTING TO CASHFREE...";

      try {
        const currentUser = auth.currentUser;

        if (!currentUser) {
          throw new Error("Please login again.");
        }

        const token = await currentUser.getIdToken();

        const cartItems = window.cartItems().map(item => ({
          productId: String(item.id),
          qty: Number(item.qty)
        }));

        const response = await fetch(
          BACKEND_URL + "/api/payments/create-order",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": "Bearer " + token
            },
            body: JSON.stringify({
              items: cartItems,
              name,
              phone,
              address,
              pin
            })
          }
        );

        const data = await response.json().catch(() => ({}));

        if (!response.ok || !data.paymentSessionId) {
          throw new Error(
            data.message || "Could not create payment session."
          );
        }

        btn.textContent = "OPENING SECURE PAYMENT...";

        await loadCashfreeSDK();

        const cashfree = window.Cashfree({
          mode: "sandbox"
        });

        await cashfree.checkout({
          paymentSessionId: data.paymentSessionId,
          redirectTarget: "_self"
        });

      } catch (error) {
        paymentMessage(error.message || "Payment could not be started.");
        btn.disabled = false;
        btn.textContent = "PAY SECURELY";
        paymentBusy = false;
      }
    });
};