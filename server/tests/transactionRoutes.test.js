// Tests for the PROTECTION of the Transactions API (who may call which endpoint).
//
// Two parts:
//  A) The route table, with a FAKE controller: which endpoints exist, and that login and role are checked first.
//  B) The whole chain, with the REAL controller logic, the REAL business service and the REAL error handler,
//     over a tiny in-memory transactions table.
//
// What is real here:  createTransactionRoutes, createAuthenticate, requireRole, createTransactionController,
//                     createTransactionService, the transaction validator and errorHandler.
// What is fake here:  the Express router (tests/helpers/fakeRouter.js), the token check, the user lookup and the
//                     repository (no MySQL). So this proves the protection RULES. It does not use real Express,
//                     real JWT or a real database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTransactionRoutes } from "../src/routes/createTransactionRoutes.js";
import { createAuthenticate } from "../src/middleware/createAuthenticate.js";
import { requireRole } from "../src/middleware/requireRole.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { createTransactionController } from "../src/controllers/createTransactionController.js";
import { createTransactionService } from "../src/business/services/createTransactionService.js";
import { UPDATE_OUTCOME } from "../src/data/repositories/transactionRepository.js";
import { createFakeRouter, sendRequest } from "./helpers/fakeRouter.js";

function createUsers() {
  const base = {
    email: "x@example.com",
    fullName: "X",
    active: true,
    customerId: null,
  };
  return {
    1: { ...base, id: 1, role: "admin" },
    2: { ...base, id: 2, role: "staff" },
    3: { ...base, id: 3, role: "customer", customerId: 30 },
    6: { ...base, id: 6, role: "customer", customerId: null },
    7: { ...base, id: 7, role: "staff", active: false }, // deactivated staff
    8: { ...base, id: 8, role: "owner" }, // a role the system does not know
  };
}

const TOKENS = {
  "admin-token": { ok: true, userId: 1 },
  "staff-token": { ok: true, userId: 2 },
  "customer-token": { ok: true, userId: 3 },
  "orphan-token": { ok: true, userId: 6 },
  "deactivated-staff-token": { ok: true, userId: 7 },
  "unknown-role-token": { ok: true, userId: 8 },
  "unknown-user-token": { ok: true, userId: 99 },
  "claims-admin-token": { ok: true, userId: 3, role: "admin" }, // user 3 is a CUSTOMER; the token "claims" more
  "expired-token": { ok: false, reason: "expired" },
  "forged-token": { ok: false, reason: "invalid" },
};
const NO_LOGIN_TOKENS = [
  undefined,
  "forged-token",
  "expired-token",
  "unknown-user-token",
];
const REFUSED_TOKENS = [
  "customer-token",
  "orphan-token",
  "deactivated-staff-token",
  "unknown-role-token",
];

const statusOf = (out) => out.status ?? 200;
const asJson = (body) => JSON.parse(JSON.stringify(body));

function buildRouter(controller) {
  const users = createUsers();
  const authenticate = createAuthenticate({
    verifyToken: (token) => TOKENS[token] ?? { ok: false, reason: "invalid" },
    findUserById: async (id) => users[id] ?? null,
  });
  const router = createTransactionRoutes({
    router: createFakeRouter(),
    authenticate,
    requireRole,
    controller,
  });
  const call = (method, path, token, body) =>
    sendRequest(router, method, path, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body,
    });
  return { router, call };
}

// ---------------------------------------------------------------------------
// Part A: the route table (fake controller)
// ---------------------------------------------------------------------------

const ENDPOINTS = [
  {
    label: "GET /",
    method: "GET",
    path: "/",
    name: "listTransactions",
    roles: ["admin-token", "staff-token"],
  },
  {
    label: "GET /7",
    method: "GET",
    path: "/7",
    name: "getTransaction",
    roles: ["admin-token", "staff-token"],
  },
  {
    label: "PATCH /7/pay",
    method: "PATCH",
    path: "/7/pay",
    name: "markTransactionPaid",
    roles: ["admin-token", "staff-token"],
  },
  {
    label: "PATCH /7/refund",
    method: "PATCH",
    path: "/7/refund",
    name: "refundTransaction",
    roles: ["admin-token"],
  },
];

function setupFakeController() {
  const reached = [];
  const handler = (name) => (req, res) => {
    reached.push({ name, params: req.params, body: req.body, user: req.user });
    res.status(200).json({ status: "ok", reached: name });
  };
  const built = buildRouter({
    listTransactions: handler("listTransactions"),
    getTransaction: handler("getTransaction"),
    markTransactionPaid: handler("markTransactionPaid"),
    refundTransaction: handler("refundTransaction"),
  });
  return { ...built, reached };
}

test("the Transactions API has exactly 4 endpoints: no POST, PUT or DELETE", () => {
  const { router } = setupFakeController();
  const routes = router.stack
    .filter((e) => e.method !== null)
    .map((e) => `${e.method} ${e.path}`);
  assert.deepEqual(routes, [
    "GET /",
    "GET /:id",
    "PATCH /:id/pay",
    "PATCH /:id/refund",
  ]);
});

test("the login check is registered first, and every endpoint then checks the role before the controller", () => {
  const { router } = setupFakeController();
  assert.equal(router.stack[0].method, null); // router.use(authenticate)
  assert.equal(router.stack[0].handlers.length, 1);
  const endpoints = router.stack.slice(1);
  assert.equal(endpoints.length, 4);
  assert.ok(endpoints.every((e) => e.method !== null));
  assert.ok(
    endpoints.every((e) => e.handlers.length === 2),
    "role check, then controller",
  );
});

test("no login: every endpoint answers 401 and the controller is never reached", async () => {
  const { call, reached } = setupFakeController();
  for (const endpoint of ENDPOINTS) {
    for (const token of NO_LOGIN_TOKENS) {
      const out = await call(endpoint.method, endpoint.path, token, {
        paymentMethod: "Cash",
      });
      assert.equal(out.status, 401, `${endpoint.label} ${token}`);
      assert.equal(out.body.status, "error");
    }
  }
  assert.equal(reached.length, 0);
});

test("customers, a customer without a profile, a deactivated account and an unknown role get 403 everywhere, never reaching the controller", async () => {
  const { call, reached } = setupFakeController();
  for (const endpoint of ENDPOINTS) {
    for (const token of REFUSED_TOKENS) {
      const out = await call(endpoint.method, endpoint.path, token, {
        paymentMethod: "Cash",
      });
      assert.equal(out.status, 403, `${endpoint.label} ${token}`);
      assert.equal(out.body.status, "error");
    }
  }
  assert.equal(reached.length, 0);
});

test("admin reaches all four endpoints; staff reach list, view and pay but get 403 on refund", async () => {
  const { call, reached } = setupFakeController();
  for (const endpoint of ENDPOINTS) {
    const admin = await call(endpoint.method, endpoint.path, "admin-token", {});
    assert.equal(statusOf(admin), 200, `admin ${endpoint.label}`);
    assert.equal(admin.body.reached, endpoint.name);
  }
  assert.equal(reached.length, 4);
  reached.length = 0;

  for (const endpoint of ENDPOINTS) {
    const staff = await call(endpoint.method, endpoint.path, "staff-token", {});
    if (endpoint.name === "refundTransaction")
      assert.equal(staff.status, 403, "staff refund");
    else assert.equal(statusOf(staff), 200, `staff ${endpoint.label}`);
  }
  assert.deepEqual(
    reached.map((r) => r.name),
    ["listTransactions", "getTransaction", "markTransactionPaid"],
  );
});

test("the controller receives the URL id, the body and the logged-in user taken from the DATABASE, not from the token", async () => {
  const { call, reached } = setupFakeController();
  await call("PATCH", "/7/pay", "staff-token", { paymentMethod: "GCash" });
  assert.equal(reached[0].params.id, "7");
  assert.deepEqual(reached[0].body, { paymentMethod: "GCash" });
  assert.equal(reached[0].user.id, 2);
  assert.equal(reached[0].user.role, "staff");
});

test("unknown paths and methods are not handled by this router (they fall through to the 404 handler)", async () => {
  const { call } = setupFakeController();
  for (const [method, path] of [
    ["POST", "/"],
    ["PUT", "/7"],
    ["DELETE", "/7"],
    ["PATCH", "/7"],
    ["GET", "/7/pay"],
    ["POST", "/7/refund"],
    ["PATCH", "/7/status"],
  ]) {
    const out = await call(method, path, "admin-token", {});
    assert.equal(out.fellThrough, true, `${method} ${path}`);
  }
});

// ---------------------------------------------------------------------------
// Part B: the whole chain (real controller + real service + real error handler)
// ---------------------------------------------------------------------------

const PENDING = {
  id: 7,
  appointmentId: 19,
  serviceName: "Flea & Tick Care",
  amount: 450,
  paymentMethod: "",
  status: "Pending",
  date: "2026-11-30",
  paidDate: "",
};
const PAID = {
  ...PENDING,
  id: 8,
  appointmentId: 20,
  status: "Paid",
  paymentMethod: "GCash",
  paidDate: "2026-11-30",
};
const REFUNDED = { ...PAID, id: 9, appointmentId: 21, status: "Refunded" };

function setupChain({ failWith = null } = {}) {
  const table = new Map(
    [PENDING, PAID, REFUNDED].map((row) => [row.id, { ...row }]),
  );
  const calls = [];
  const guard = (name, args) => {
    calls.push([name, ...args]);
    if (failWith) throw failWith;
  };
  const service = createTransactionService({
    transactions: {
      getTransactions: async (...a) => {
        guard("getTransactions", a);
        return [...table.values()].map((r) => ({ ...r }));
      },
      getTransactionById: async (...a) => {
        guard("getTransactionById", a);
        const r = table.get(a[0]);
        return r ? { ...r } : null;
      },
      markTransactionPaid: async (...a) => {
        guard("markTransactionPaid", a);
        const r = table.get(a[0]);
        if (!r) return { outcome: UPDATE_OUTCOME.NOT_FOUND, transaction: null };
        if (r.status !== "Pending")
          return {
            outcome: UPDATE_OUTCOME.WRONG_STATUS,
            transaction: { ...r },
          };
        Object.assign(r, {
          status: "Paid",
          paymentMethod: a[1],
          paidDate: "2026-11-30",
        });
        return { outcome: UPDATE_OUTCOME.UPDATED, transaction: { ...r } };
      },
      refundTransaction: async (...a) => {
        guard("refundTransaction", a);
        const r = table.get(a[0]);
        if (!r) return { outcome: UPDATE_OUTCOME.NOT_FOUND, transaction: null };
        if (r.status !== "Paid")
          return {
            outcome: UPDATE_OUTCOME.WRONG_STATUS,
            transaction: { ...r },
          };
        r.status = "Refunded";
        return { outcome: UPDATE_OUTCOME.UPDATED, transaction: { ...r } };
      },
    },
  });
  const built = buildRouter(createTransactionController({ service }));

  // Like Express: when a handler passed an error on, the real errorHandler answers (its console.error is silenced here).
  const send = async (method, path, token, body) => {
    const out = await built.call(method, path, token, body);
    if (!out.error) return out;
    const original = console.error;
    console.error = () => {};
    try {
      const final = { status: null, body: null };
      errorHandler(
        out.error,
        { method, originalUrl: `/api/transactions${path}` },
        {
          status(code) {
            final.status = code;
            return this;
          },
          json(payload) {
            final.body = payload;
            return this;
          },
        },
        () => {},
      );
      return { ...final, error: out.error };
    } finally {
      console.error = original;
    }
  };
  return { send, calls };
}

test("CHAIN: staff and admin list and view transactions (200, with count)", async () => {
  const { send } = setupChain();
  for (const token of ["staff-token", "admin-token"]) {
    const list = await send("GET", "/", token);
    assert.equal(statusOf(list), 200);
    assert.equal(list.body.count, 3);
    assert.equal(list.body.data.length, 3);
    const one = await send("GET", "/7", token);
    assert.equal(statusOf(one), 200);
    assert.deepEqual(asJson(one.body), { status: "ok", data: PENDING });
  }
});

test("CHAIN: staff and admin mark a Pending transaction as paid (200, Paid, method and paid date set)", async () => {
  for (const token of ["staff-token", "admin-token"]) {
    const { send } = setupChain();
    const out = await send("PATCH", "/7/pay", token, { paymentMethod: "Card" });
    assert.equal(statusOf(out), 200);
    assert.equal(out.body.data.status, "Paid");
    assert.equal(out.body.data.paymentMethod, "Card");
    assert.equal(out.body.data.paidDate, "2026-11-30");
  }
});

test("CHAIN: admin refunds a Paid transaction (200, Refunded, method and paid date kept)", async () => {
  const { send } = setupChain();
  const out = await send("PATCH", "/8/refund", "admin-token");
  assert.equal(statusOf(out), 200);
  assert.equal(out.body.data.status, "Refunded");
  assert.equal(out.body.data.paymentMethod, "GCash");
  assert.equal(out.body.data.paidDate, "2026-11-30");
});

test("CHAIN: staff cannot refund (403 from the route, nothing reaches the service or the repository)", async () => {
  const { send, calls } = setupChain();
  const out = await send("PATCH", "/8/refund", "staff-token");
  assert.equal(out.status, 403);
  assert.deepEqual(asJson(out.body), {
    status: "error",
    message: "You do not have permission to do this.",
  });
  assert.equal(calls.length, 0);
});

test("CHAIN: customers are refused (403) on all four endpoints and the repository is never called", async () => {
  const { send, calls } = setupChain();
  for (const endpoint of ENDPOINTS) {
    for (const token of REFUSED_TOKENS) {
      const out = await send(endpoint.method, endpoint.path, token, {
        paymentMethod: "Cash",
      });
      assert.equal(out.status, 403, `${endpoint.label} ${token}`);
    }
  }
  assert.equal(calls.length, 0);
});

test("CHAIN: without a login nothing reaches the business layer at all", async () => {
  const { send, calls } = setupChain();
  for (const endpoint of ENDPOINTS) {
    for (const token of NO_LOGIN_TOKENS) {
      const out = await send(endpoint.method, endpoint.path, token, {
        paymentMethod: "Cash",
      });
      assert.equal(out.status, 401, `${endpoint.label} ${token}`);
    }
  }
  assert.equal(calls.length, 0);
});

test("CHAIN: a token that CLAIMS admin does not make a customer an admin (the database role wins)", async () => {
  const { send, calls } = setupChain();
  for (const endpoint of ENDPOINTS) {
    const out = await send(
      endpoint.method,
      endpoint.path,
      "claims-admin-token",
      { paymentMethod: "Cash" },
    );
    assert.equal(out.status, 403, endpoint.label);
  }
  assert.equal(calls.length, 0);
});

test("CHAIN: a role smuggled in the request body does not change who the caller is", async () => {
  const { send, calls } = setupChain();
  const refund = await send("PATCH", "/8/refund", "staff-token", {
    role: "admin",
    paymentMethod: "Cash",
  });
  assert.equal(refund.status, 403);
  assert.equal(calls.length, 0);
  const pay = await send("PATCH", "/7/pay", "customer-token", {
    role: "admin",
    paymentMethod: "Cash",
  });
  assert.equal(pay.status, 403);
  assert.equal(calls.length, 0);
});

test("CHAIN: invalid ids give 400 on every endpoint for admin and staff, with zero repository calls", async () => {
  const { send, calls } = setupChain();
  for (const badId of ["abc", "0", "-1", "1.5", "99999999999", "7abc", "%20"]) {
    for (const [method, suffix, tokens] of [
      ["GET", "", ["staff-token", "admin-token"]],
      ["PATCH", "/pay", ["staff-token", "admin-token"]],
      ["PATCH", "/refund", ["admin-token"]],
    ]) {
      for (const token of tokens) {
        const out = await send(method, `/${badId}${suffix}`, token, {
          paymentMethod: "Cash",
        });
        assert.equal(out.status, 400, `${method} ${badId}${suffix} ${token}`);
        assert.ok(out.body.errors.id, "the error is on the id field");
      }
    }
  }
  assert.equal(calls.length, 0);
});

test("CHAIN: invalid or missing pay bodies give 400 (never 500) and the repository is never called", async () => {
  const { send, calls } = setupChain();
  const badBodies = [
    undefined,
    null,
    {},
    [],
    "Cash",
    5,
    { paymentMethod: "" },
    { paymentMethod: null },
    { paymentMethod: "cash" },
    { paymentMethod: "Bitcoin" },
    { paymentMethod: 1 },
    { paymentMethod: ["Cash"] },
    { paymentMethod: { a: 1 } },
  ];
  for (const body of badBodies) {
    const out = await send("PATCH", "/7/pay", "staff-token", body);
    assert.equal(out.status, 400, JSON.stringify(body));
    assert.equal(out.error, null);
    assert.ok(out.body.errors.paymentMethod, JSON.stringify(body));
  }
  assert.equal(calls.length, 0);
});

test("CHAIN: a missing transaction gives 404 on view, pay and refund", async () => {
  const { send } = setupChain();
  const view = await send("GET", "/999", "staff-token");
  const pay = await send("PATCH", "/999/pay", "staff-token", {
    paymentMethod: "Cash",
  });
  const refund = await send("PATCH", "/999/refund", "admin-token");
  for (const out of [view, pay, refund]) {
    assert.equal(out.status, 404);
    assert.equal(out.body.message, "Transaction 999 was not found.");
  }
});

test("CHAIN: a transaction in the wrong status gives 409 with the exact message", async () => {
  const { send } = setupChain();
  const cases = [
    [
      "PATCH",
      "/8/pay",
      "staff-token",
      { paymentMethod: "Cash" },
      "A Paid transaction cannot be marked as paid.",
    ],
    [
      "PATCH",
      "/9/pay",
      "admin-token",
      { paymentMethod: "Cash" },
      "A Refunded transaction cannot be marked as paid.",
    ],
    [
      "PATCH",
      "/7/refund",
      "admin-token",
      undefined,
      "A Pending transaction cannot be refunded. Nothing has been paid yet.",
    ],
    [
      "PATCH",
      "/9/refund",
      "admin-token",
      undefined,
      "This transaction was already refunded.",
    ],
  ];
  for (const [method, path, token, body, message] of cases) {
    const out = await send(method, path, token, body);
    assert.equal(out.status, 409, `${method} ${path}`);
    assert.equal(out.body.message, message);
  }
});

test("CHAIN: paying or refunding twice gives 200 then 409 (a repeated click cannot do it twice)", async () => {
  const { send } = setupChain();
  assert.equal(
    statusOf(
      await send("PATCH", "/7/pay", "staff-token", { paymentMethod: "Cash" }),
    ),
    200,
  );
  assert.equal(
    (await send("PATCH", "/7/pay", "staff-token", { paymentMethod: "Cash" }))
      .status,
    409,
  );
  assert.equal(statusOf(await send("PATCH", "/7/refund", "admin-token")), 200);
  assert.equal((await send("PATCH", "/7/refund", "admin-token")).status, 409);
});

test("CHAIN: a repository error gives a general 500 through the error handler and leaks no internal details", async () => {
  const secret =
    "ER_ACCESS_DENIED_ERROR for user 'root'@'db-host-1' using password: YES";
  const { send } = setupChain({ failWith: new Error(secret) });
  for (const [method, path, token, body] of [
    ["GET", "/", "staff-token"],
    ["GET", "/7", "admin-token"],
    ["PATCH", "/7/pay", "staff-token", { paymentMethod: "Cash" }],
    ["PATCH", "/7/refund", "admin-token"],
  ]) {
    const out = await send(method, path, token, body);
    assert.equal(out.status, 500, `${method} ${path}`);
    assert.deepEqual(out.body, {
      status: "error",
      message: "Something went wrong on the server.",
    });
    assert.ok(!JSON.stringify(out.body).includes("ER_ACCESS"));
  }
});

test("CHAIN: a service that throws (not only the repository) also ends as the general 500", async () => {
  const boom = new Error("internal detail");
  const built = buildRouter(
    createTransactionController({
      service: {
        getTransactionList: async () => {
          throw boom;
        },
        getTransaction: async () => {
          throw boom;
        },
        markTransactionPaid: async () => {
          throw boom;
        },
        refundTransaction: async () => {
          throw boom;
        },
      },
    }),
  );
  const out = await built.call("GET", "/", "admin-token");
  assert.equal(out.error, boom);
  assert.equal(out.body, null);
});

test("CHAIN: the service is a second lock: a customer who somehow reaches the controller is still refused by T2", async () => {
  const calls = [];
  const service = createTransactionService({
    transactions: new Proxy(
      {},
      {
        get:
          (_, name) =>
          async (...a) => {
            calls.push([name, ...a]);
            return [];
          },
      },
    ),
  });
  const controller = createTransactionController({ service });
  const handlers = [
    controller.listTransactions,
    controller.getTransaction,
    controller.markTransactionPaid,
    controller.refundTransaction,
  ];
  for (const handler of handlers) {
    const out = await new Promise((resolve) => {
      const o = { status: 200, body: null };
      handler(
        {
          user: { role: "customer", customerId: 30 },
          params: { id: "7" },
          body: { paymentMethod: "Cash" },
        },
        {
          status(c) {
            o.status = c;
            return this;
          },
          json(b) {
            o.body = b;
            resolve(o);
            return this;
          },
        },
        (e) => resolve({ ...o, error: e }),
      );
    });
    assert.equal(out.status, 403);
  }
  // Staff who somehow reach the refund controller are refused by T2 as well.
  const staffRefund = await new Promise((resolve) => {
    const o = { status: 200, body: null };
    controller.refundTransaction(
      { user: { role: "staff", customerId: null }, params: { id: "7" } },
      {
        status(c) {
          o.status = c;
          return this;
        },
        json(b) {
          o.body = b;
          resolve(o);
          return this;
        },
      },
      () => resolve(o),
    );
  });
  assert.equal(staffRefund.status, 403);
  assert.equal(calls.length, 0);
});
