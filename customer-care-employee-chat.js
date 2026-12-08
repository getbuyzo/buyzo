
"use strict";

import { auth, BACKEND_URL } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

const $ = id => document.getElementById(id);

let pollTimer = null;
let loading = false;
let sending = false;
let lastMessageId = "";
let firstLoad = true;

function addChatUI() {
  if ($("employeeAdminChat")) return;

  const style = document.createElement("style");
  style.textContent = `
    #employeeAdminChat{margin:20px 0;background:#151f30;border:1px solid #35445c;border-radius:15px;overflow:hidden}
    #employeeAdminChat .chat-head{padding:15px;background:#1b2a40;display:flex;justify-content:space-between;align-items:center;gap:8px}
    #employeeAdminChat .chat-head strong{font-size:15px}
    #employeeAdminChat .chat-unread{font-size:11px;color:#f5c400}
    #employeeAdminChat .chat-messages{height:260px;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:9px}
    #employeeAdminChat .chat-empty{color:#9ca9bd;text-align:center;font-size:13px;padding:35px 8px}
    #employeeAdminChat .chat-msg{max-width:88%;padding:10px 12px;border-radius:11px;font-size:13px;line-height:1.5;overflow-wrap:anywhere}
    #employeeAdminChat .chat-msg.admin{align-self:flex-start;background:#26364d;color:#fff}
    #employeeAdminChat .chat-msg.employee{align-self:flex-end;background:#f5c400;color:#111}
    #employeeAdminChat .chat-time{font-size:10px;opacity:.7;margin-top:5px;text-align:right}
    #employeeAdminChat .chat-compose{display:flex;gap:8px;padding:10px;border-top:1px solid #35445c}
    #employeeAdminChat .chat-compose textarea{flex:1;min-width:0;min-height:44px;height:44px;resize:vertical;padding:11px;font-size:13px}
    #employeeAdminChat .chat-compose button{width:78px;margin:0;padding:10px;background:#f5c400;color:#111}
    #employeeChatStatus{font-size:11px;color:#9ca9bd;padding:0 12px 10px}
  `;
  document.head.appendChild(style);

  const panel = document.createElement("section");
  panel.id = "employeeAdminChat";
  panel.innerHTML = `
    <div class="chat-head">
      <strong>💬 ADMIN MESSAGES</strong>
      <span class="chat-unread" id="employeeChatUnread"></span>
    </div>
    <div class="chat-messages" id="employeeChatMessages">
      <div class="chat-empty">Loading Admin Inbox...</div>
    </div>
    <div id="employeeChatStatus">Private chat with BUYZO Admin</div>
    <form class="chat-compose" id="employeeChatForm">
      <textarea id="employeeChatInput" maxlength="2000"
        placeholder="Write a message to Admin..." required></textarea>
      <button id="employeeChatSend" type="submit">Send</button>
    </form>
  `;

  const profile = document.querySelector("#dashboard .profile");

  if (profile) {
    profile.insertAdjacentElement("afterend", panel);
  } else {
    $("dashboard").prepend(panel);
  }

  $("employeeChatForm").addEventListener("submit", sendMessage);
}

async function api(path, options = {}) {
  if (!auth.currentUser) {
    throw new Error("Please login first.");
  }

  const token = await auth.currentUser.getIdToken();

  const response = await fetch(BACKEND_URL + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token,
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || "Request failed.");
  }

  return data;
}

function dateLabel(value) {
  if (!value) return "";

  let date = null;

  if (typeof value.toDate === "function") {
    date = value.toDate();
  } else if (value._seconds) {
    date = new Date(value._seconds * 1000);
  } else if (value.seconds) {
    date = new Date(value.seconds * 1000);
  } else if (typeof value === "string") {
    date = new Date(value);
  }

  if (!date || Number.isNaN(date.getTime())) return "";

  return date.toLocaleString([], {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function safe(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[c]);
}

async function loadMessages(showError = false) {
  if (!auth.currentUser || loading) return;

  loading = true;

  try {
    const data = await api(
      "/api/customer-care/chat/messages"
    );

    const messages = Array.isArray(data.messages)
      ? data.messages
      : [];

    const newest = messages.length
      ? messages[messages.length - 1]
      : null;

    if (
      !firstLoad &&
      newest &&
      newest.id !== lastMessageId &&
      newest.senderRole === "admin"
    ) {
      $("employeeChatUnread").textContent = "NEW MESSAGE";
    } else if (
      newest &&
      newest.senderRole === "employee"
    ) {
      $("employeeChatUnread").textContent = "";
    }

    if (newest) {
      lastMessageId = newest.id;
    }

    firstLoad = false;

    $("employeeChatMessages").innerHTML = messages.length
      ? messages.map(message => `
          <div class="chat-msg ${
            message.senderRole === "employee"
              ? "employee"
              : "admin"
          }">
            ${safe(message.text)}
            <div class="chat-time">
              ${
                message.senderRole === "employee"
                  ? "You"
                  : "Admin"
              }
              · ${safe(dateLabel(message.createdAt))}
            </div>
          </div>
        `).join("")
      : `
          <div class="chat-empty">
            এখনও কোনো মেসেজ নেই। Admin-কে প্রথম মেসেজ পাঠাতে পারো।
          </div>
        `;

    $("employeeChatMessages").scrollTop =
      $("employeeChatMessages").scrollHeight;

    $("employeeChatStatus").textContent =
      "Private conversation · Auto refresh every 5 seconds";

  } catch (error) {
    if (showError) {
      $("employeeChatStatus").textContent =
        "Inbox error: " + error.message;
    }
  } finally {
    loading = false;
  }
}

async function sendMessage(event) {
  event.preventDefault();

  const text = $("employeeChatInput").value.trim();

  if (!text || sending) return;

  sending = true;
  $("employeeChatSend").disabled = true;
  $("employeeChatSend").textContent = "...";

  try {
    await api("/api/customer-care/chat/messages", {
      method: "POST",
      body: JSON.stringify({ text })
    });

    $("employeeChatInput").value = "";
    $("employeeChatUnread").textContent = "";

    await loadMessages(true);

  } catch (error) {
    $("employeeChatStatus").textContent =
      "Message failed: " + error.message;

  } finally {
    sending = false;
    $("employeeChatSend").disabled = false;
    $("employeeChatSend").textContent = "Send";
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
  }

  pollTimer = null;
}

onAuthStateChanged(auth, user => {
  stopPolling();

  if (!user) {
    const panel = $("employeeAdminChat");

    if (panel) panel.remove();

    firstLoad = true;
    lastMessageId = "";
    return;
  }

  addChatUI();

  firstLoad = true;
  lastMessageId = "";

  loadMessages(true);

  pollTimer = setInterval(() => {
    loadMessages(false);
  }, 5000);
});
