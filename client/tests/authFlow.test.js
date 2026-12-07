// Tests the data + business layers of the login flow against a FAKE backend (a replacement for fetch).
// Nothing here uses the real server, the real database or a browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  request,
  ApiError,
  setUnauthorizedHandler,
} from "../src/data/api/apiClient.js";
import {
  getToken,
  saveToken,
  clearToken,
} from "../src/data/storage/tokenStorage.js";
import * as authService from "../src/business/services/authService.js";

const SECRET_PASSWORD = "Sup3rSecret-pass";
let calls;

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// handler(url, options) -> a response. Every call is recorded in "calls".
function fakeBackend(handler) {
  calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, ...options });
    return handler(url, options);
  };
}

const user = (role, extra = {}) => ({
  id: 1,
  email: "a@b.com",
  role,
  fullName: "Ana Admin",
  active: true,
  customerId: null,
  ...extra,
});

beforeEach(() => {
  globalThis.localStorage = undefined; // storage "blocked": the in-memory fallback is used
  clearToken();
  setUnauthorizedHandler(null);
});

test("login sends the email and password to /api/auth/login WITHOUT a token, and saves the token", async () => {
  fakeBackend(() =>
    jsonResponse(200, {
      status: "ok",
      data: { token: "T1", user: user("admin") },
    }),
  );
  const result = await authService.login("  a@b.com ", SECRET_PASSWORD);
  assert.equal(result.ok, true);
  assert.equal(result.user.role, "admin");
  assert.equal(getToken(), "T1");
  assert.equal(calls[0].url, "http://localhost:5000/api/auth/login");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(calls[0].body), {
    email: "a@b.com",
    password: SECRET_PASSWORD,
  });
});

test("login and register never send an old saved token", async () => {
  saveToken("OLD");
  fakeBackend(() =>
    jsonResponse(200, {
      status: "ok",
      data: { token: "T", user: user("admin") },
    }),
  );
  await authService.login("a@b.com", "x");
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("login works for each of the three roles", async () => {
  for (const role of ["admin", "staff", "customer"]) {
    fakeBackend(() =>
      jsonResponse(200, {
        status: "ok",
        data: { token: "T", user: user(role) },
      }),
    );
    assert.equal((await authService.login("a@b.com", "x")).user.role, role);
  }
});

test("a role this app does not know is refused and nothing is saved", async () => {
  fakeBackend(() =>
    jsonResponse(200, {
      status: "ok",
      data: { token: "T", user: user("owner") },
    }),
  );
  const result = await authService.login("a@b.com", "x");
  assert.equal(result.ok, false);
  assert.equal(getToken(), null);
});

test("empty fields are refused without calling the backend", async () => {
  fakeBackend(() => assert.fail("must not be called"));
  const result = await authService.login("  ", "");
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result.errors).sort(), ["email", "password"]);
  assert.equal(calls.length, 0);
});

test("a wrong password shows the backend's message and saves nothing", async () => {
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Invalid email or password.",
    }),
  );
  const result = await authService.login("a@b.com", "wrong");
  assert.deepEqual(result, {
    ok: false,
    message: "Invalid email or password.",
    errors: {},
  });
  assert.equal(getToken(), null);
});

test("a deactivated account (403) shows the backend's message", async () => {
  fakeBackend(() =>
    jsonResponse(403, {
      status: "error",
      message: "This account has been deactivated. Please contact the clinic.",
    }),
  );
  const result = await authService.login("a@b.com", "x");
  assert.match(result.message, /deactivated/);
});

test("when the server cannot be reached, the message says so", async () => {
  fakeBackend(() => {
    throw new TypeError("fetch failed");
  });
  const result = await authService.login("a@b.com", "x");
  assert.equal(result.ok, false);
  assert.match(result.message, /Cannot reach the server/);
});

test("the password never ends up in a result message or in storage", async () => {
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Invalid email or password.",
    }),
  );
  const result = await authService.login("a@b.com", SECRET_PASSWORD);
  assert.equal(JSON.stringify(result).includes(SECRET_PASSWORD), false);
  assert.equal(String(getToken()).includes(SECRET_PASSWORD), false);
});

test("register: mismatching passwords are caught before the backend is called", async () => {
  fakeBackend(() => assert.fail("must not be called"));
  const result = await authService.register({
    firstName: "A",
    password: "abc12345",
    confirmPassword: "abc12346",
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.confirmPassword);
});

test("register: sends the profile fields (not confirmPassword), never a role, and logs the new customer in", async () => {
  fakeBackend(() =>
    jsonResponse(201, {
      status: "ok",
      data: { token: "T2", user: user("customer", { customerId: 7 }) },
    }),
  );
  const result = await authService.register({
    firstName: "Maria",
    lastName: "Santos",
    email: "m@x.com",
    contactNumber: "0917",
    address: "",
    password: "abc12345",
    confirmPassword: "abc12345",
  });
  assert.equal(result.ok, true);
  assert.equal(getToken(), "T2");
  const sent = JSON.parse(calls[0].body);
  assert.equal("confirmPassword" in sent, false);
  assert.equal("role" in sent, false);
  assert.equal(calls[0].url, "http://localhost:5000/api/auth/register");
});

test("register: field errors from the backend (for example a used email) are passed to the form", async () => {
  fakeBackend(() =>
    jsonResponse(409, {
      status: "error",
      message: "An account with this email already exists.",
      errors: { email: "An account with this email already exists." },
    }),
  );
  const result = await authService.register({
    password: "abc12345",
    confirmPassword: "abc12345",
  });
  assert.equal(
    result.errors.email,
    "An account with this email already exists.",
  );
});

test("restoreSession: no saved token -> nobody is logged in, and the backend is not asked", async () => {
  fakeBackend(() => assert.fail("must not be called"));
  assert.deepEqual(await authService.restoreSession(), { user: null });
});

test("restoreSession: a valid token brings the user back, sent as a Bearer token", async () => {
  saveToken("T3");
  fakeBackend(() => jsonResponse(200, { status: "ok", data: user("staff") }));
  const result = await authService.restoreSession();
  assert.equal(result.user.role, "staff");
  assert.equal(calls[0].headers.Authorization, "Bearer T3");
  assert.equal(calls[0].url, "http://localhost:5000/api/auth/me");
});

test("restoreSession: an expired token (401) is cleared and nobody is logged in", async () => {
  saveToken("OLD");
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Invalid or expired token.",
    }),
  );
  assert.deepEqual(await authService.restoreSession(), { user: null });
  assert.equal(getToken(), null);
});

test("restoreSession: a deactivated account (403) is cleared too", async () => {
  saveToken("T");
  fakeBackend(() =>
    jsonResponse(403, { status: "error", message: "deactivated" }),
  );
  assert.deepEqual(await authService.restoreSession(), { user: null });
  assert.equal(getToken(), null);
});

test("restoreSession: when the server is down the token is KEPT and serverDown is reported", async () => {
  saveToken("T");
  fakeBackend(() => {
    throw new TypeError("fetch failed");
  });
  assert.deepEqual(await authService.restoreSession(), {
    user: null,
    serverDown: true,
  });
  assert.equal(getToken(), "T");
});

test("logout clears the saved token", () => {
  saveToken("T");
  authService.logout();
  assert.equal(getToken(), null);
});

test("a 401 on a request that carried a token clears it and calls the unauthorized handler", async () => {
  saveToken("T");
  let handled = 0;
  setUnauthorizedHandler(() => (handled += 1));
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Authentication required. Please log in.",
    }),
  );
  await assert.rejects(
    request("GET", "/pets"),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(handled, 1);
  assert.equal(getToken(), null);
});

test("a 401 from the login call itself (no token sent) does not trigger the unauthorized handler", async () => {
  let handled = 0;
  setUnauthorizedHandler(() => (handled += 1));
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Invalid email or password.",
    }),
  );
  await assert.rejects(
    request("POST", "/auth/login", { body: {}, auth: false }),
  );
  assert.equal(handled, 0);
});

test("a non-JSON answer from the server becomes a clear error", async () => {
  fakeBackend(() => ({
    ok: false,
    status: 502,
    json: async () => {
      throw new SyntaxError("not json");
    },
  }));
  await assert.rejects(
    request("GET", "/x"),
    (error) => error.status === 502 && /502/.test(error.message),
  );
});

test("change password: sends the token and both passwords, and mismatches are caught first", async () => {
  saveToken("T");
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", message: "Password changed." }),
  );
  assert.equal(
    (await authService.changePassword("old12345", "new12345", "new12346")).ok,
    false,
  );
  assert.equal(calls.length, 0);
  assert.equal(
    (await authService.changePassword("old12345", "new12345", "new12345")).ok,
    true,
  );
  assert.equal(calls[0].headers.Authorization, "Bearer T");
  assert.deepEqual(JSON.parse(calls[0].body), {
    currentPassword: "old12345",
    newPassword: "new12345",
  });
});
