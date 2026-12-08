
import { auth } from "./firebase.js";
import { BACKEND_URL } from "./firebase.js";

export async function backendRequest(path, options = {}) {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("Please login first.");
  }

  const token = await user.getIdToken();

  const response = await fetch(
    `${BACKEND_URL}${path}`,
    {
      ...options,
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
        ...(options.headers || {})
      }
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.message || "Backend request failed.");
  }

  return data;
}

export async function verifyBackend() {
  return backendRequest("/api/admin/verify");
}

export async function getBackendStatus() {
  return backendRequest("/api/admin/status");
}
