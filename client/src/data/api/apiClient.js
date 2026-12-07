// DATA LAYER: the one place that talks to the PetCare backend with fetch().
// Every repository uses request() so that the address, the login token, the JSON handling and the error
// handling are written only once.
//
// The backend address is http://localhost:5000/api by default.
// To use another address, create client/.env.local with:  VITE_API_URL=http://localhost:5000/api
import { getToken, clearToken } from "../storage/tokenStorage.js";

const API_URL = (
  import.meta.env?.VITE_API_URL ?? "http://localhost:5000/api"
).replace(/\/+$/, "");

// What request() throws when something goes wrong. The backend's message is safe to show to the user.
//   status: the HTTP status (400, 401, 403, 404, 409, 500...), or 0 when the server could not be reached
//   errors: field messages from the backend, for example { email: "Email is required." } (or undefined)
export class ApiError extends Error {
  constructor(message, status, errors) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errors = errors;
  }
}

// The app registers a function here that runs when the backend says "you are not logged in" (401)
// for a request that carried a token. AuthContext uses it to send the user back to the login page.
let onUnauthorized = null;
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

// request("POST", "/auth/login", { body: { email, password } })
// Returns the parsed JSON answer ({ status: "ok", data: ..., ... }). Throws ApiError for any failure.
// options.auth = false sends no token (used for login and register).
export async function request(method, path, { body, auth = true } = {}) {
  const headers = { Accept: "application/json" };
  const token = auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(
      "Cannot reach the server. Please check that the PetCare backend is running.",
      0,
    );
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // the answer was not JSON (for example an error page): handled below
  }

  if (!response.ok) {
    if (response.status === 401 && token) {
      clearToken(); // the saved login is no longer valid
      if (onUnauthorized) onUnauthorized();
    }
    throw new ApiError(
      payload?.message ??
        `The server answered with an error (${response.status}).`,
      response.status,
      payload?.errors,
    );
  }
  if (payload === null)
    throw new ApiError(
      "The server sent an answer that could not be read.",
      response.status,
    );
  return payload;
}
