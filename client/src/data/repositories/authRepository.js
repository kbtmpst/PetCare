// DATA LAYER: the authentication calls to the backend (/api/auth/...). No rules here, only the requests.
import { request } from "../api/apiClient.js";

// Logs in. Returns { token, user }.
export async function login(email, password) {
  const answer = await request("POST", "/auth/login", {
    body: { email, password },
    auth: false,
  });
  return answer.data;
}

// Customer self-registration. Returns { token, user } (the new customer is logged in straight away).
export async function register(fields) {
  const answer = await request("POST", "/auth/register", {
    body: fields,
    auth: false,
  });
  return answer.data;
}

// The logged-in user, read from the token. Returns { id, email, role, fullName, active, customerId }.
export async function getCurrentUser() {
  const answer = await request("GET", "/auth/me");
  return answer.data;
}

export async function changePassword(currentPassword, newPassword) {
  await request("POST", "/auth/change-password", {
    body: { currentPassword, newPassword },
  });
}
