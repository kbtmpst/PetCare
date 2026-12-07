// BUSINESS LAYER: logging in, signing up, restoring a saved login and logging out.
// The page (presentation) calls these functions. They use the auth repository (data) for the real backend
// and the token storage (data) to remember the login. Nothing here draws anything on screen.
//
// Every function returns a result object and does not throw for a normal problem:
//   { ok: true, user }                               it worked
//   { ok: false, message, errors }                   it did not ("errors" holds messages per field, may be {})
import * as authRepository from "../../data/repositories/authRepository.js";
import {
  saveToken,
  getToken,
  clearToken,
} from "../../data/storage/tokenStorage.js";
import { isKnownRole } from "./accessService.js";
import { ApiError } from "../../data/api/apiClient.js";

function failureFrom(error, fallbackMessage) {
  if (error instanceof ApiError)
    return { ok: false, message: error.message, errors: error.errors ?? {} };
  return { ok: false, message: fallbackMessage, errors: {} };
}

// A login whose role this app does not know is refused (the backend only creates admin, staff, customer).
function acceptSession({ token, user }) {
  if (!token || !user || !isKnownRole(user.role)) {
    clearToken();
    return {
      ok: false,
      message: "The server sent an account this app cannot use.",
      errors: {},
    };
  }
  saveToken(token);
  return { ok: true, user };
}

export async function login(email, password) {
  const errors = {};
  if (!String(email ?? "").trim()) errors.email = "Email is required.";
  if (!password) errors.password = "Password is required.";
  if (Object.keys(errors).length > 0)
    return {
      ok: false,
      message: "Please fill in your email and password.",
      errors,
    };

  try {
    return acceptSession(
      await authRepository.login(String(email).trim(), password),
    );
  } catch (error) {
    return failureFrom(error, "Could not log in. Please try again.");
  }
}

// fields = { firstName, lastName, email, contactNumber, address, password, confirmPassword }
export async function register(fields) {
  const { confirmPassword, ...toSend } = fields;
  if (toSend.password !== confirmPassword) {
    return {
      ok: false,
      message: "Please check the fields.",
      errors: { confirmPassword: "The passwords do not match." },
    };
  }
  try {
    return acceptSession(await authRepository.register(toSend));
  } catch (error) {
    return failureFrom(
      error,
      "Could not create the account. Please try again.",
    );
  }
}

// Called once when the app starts. If a login token is saved, asks the backend who it belongs to.
//   { user: null }                      nobody is logged in (no token, or the token is no longer valid)
//   { user }                            the saved login is still good
//   { user: null, serverDown: true }    the backend could not be reached (the saved token is kept)
export async function restoreSession() {
  if (!getToken()) return { user: null };
  try {
    const user = await authRepository.getCurrentUser();
    if (!isKnownRole(user?.role) || user.active === false) {
      clearToken();
      return { user: null };
    }
    return { user };
  } catch (error) {
    if (error instanceof ApiError && error.status === 0)
      return { user: null, serverDown: true };
    clearToken(); // 401 or 403: the saved login is not valid any more
    return { user: null };
  }
}

export function logout() {
  clearToken();
}

// newPassword rules are checked by the backend (at least 8 characters, a letter and a number).
export async function changePassword(
  currentPassword,
  newPassword,
  confirmPassword,
) {
  if (newPassword !== confirmPassword) {
    return {
      ok: false,
      message: "Please check the fields.",
      errors: { confirmPassword: "The passwords do not match." },
    };
  }
  try {
    await authRepository.changePassword(currentPassword, newPassword);
    return { ok: true };
  } catch (error) {
    return failureFrom(
      error,
      "Could not change the password. Please try again.",
    );
  }
}
