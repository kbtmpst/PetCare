// Tests for the transaction controller logic, using a FAKE business service and FAKE request/response objects.
// No Express, no MySQL, no login. They prove: who the actor is, which status code each result gets, and the response shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTransactionController } from "../src/controllers/createTransactionController.js";

const STAFF_USER = { id: 1, role: "staff", customerId: null };
const ADMIN_USER = { id: 2, role: "admin", customerId: null };
const TRANSACTION = {
  id: 7,
  appointmentId: 19,
  serviceName: "Flea & Tick Care",
  amount: 450,
  paymentMethod: "",
  status: "Pending",
  date: "2026-11-30",
  paidDate: "",
};

// A fake service that records every call and answers with whatever "answer" holds.
function fakeService(answer) {
  const calls = [];
  const record =
    (name) =>
    async (...args) => {
      calls.push({ name, args });
      if (answer instanceof Error) throw answer;
      return answer;
    };
  return {
    calls,
    service: {
      getTransactionList: record("getTransactionList"),
      getTransaction: record("getTransaction"),
      markTransactionPaid: record("markTransactionPaid"),
      refundTransaction: record("refundTransaction"),
    },
  };
}

// Runs a handler with a fake request and waits until it answered (res.json) or passed an error on (next).
function run(handler, { user, params = {}, query = {}, body } = {}) {
  return new Promise((resolve) => {
    const out = { status: 200, headers: {}, body: null, error: null };
    const res = {
      status(code) {
        out.status = code;
        return this;
      },
      location(url) {
        out.headers.location = url;
        return this;
      },
      json(payload) {
        out.body = payload;
        resolve(out);
        return this;
      },
    };
    handler({ user, params, query, body }, res, (error) => {
      out.error = error ?? null;
      resolve(out);
    });
  });
}

const ok = (extra) => ({ ok: true, ...extra });

test("list: calls the service with the actor only, answers 200 with count and data", async () => {
  const { service, calls } = fakeService(
    ok({ transactions: [TRANSACTION, TRANSACTION] }),
  );
  const out = await run(
    createTransactionController({ service }).listTransactions,
    { user: STAFF_USER },
  );
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, {
    status: "ok",
    count: 2,
    data: [TRANSACTION, TRANSACTION],
  });
  assert.deepEqual(calls, [
    { name: "getTransactionList", args: [{ role: "staff", customerId: null }] },
  ]);
});

test("get one: passes the URL id (as text) and the actor, answers 200 with data", async () => {
  const { service, calls } = fakeService(ok({ transaction: TRANSACTION }));
  const out = await run(
    createTransactionController({ service }).getTransaction,
    { user: ADMIN_USER, params: { id: "7" } },
  );
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { status: "ok", data: TRANSACTION });
  assert.deepEqual(calls, [
    {
      name: "getTransaction",
      args: ["7", { role: "admin", customerId: null }],
    },
  ]);
});

test("pay: passes the URL id, the body and the actor, answers 200 with data", async () => {
  const paid = {
    ...TRANSACTION,
    status: "Paid",
    paymentMethod: "GCash",
    paidDate: "2026-11-30",
  };
  const { service, calls } = fakeService(ok({ transaction: paid }));
  const out = await run(
    createTransactionController({ service }).markTransactionPaid,
    { user: STAFF_USER, params: { id: "7" }, body: { paymentMethod: "GCash" } },
  );
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { status: "ok", data: paid });
  assert.deepEqual(calls, [
    {
      name: "markTransactionPaid",
      args: [
        "7",
        { paymentMethod: "GCash" },
        { role: "staff", customerId: null },
      ],
    },
  ]);
});

test("refund: passes the URL id and the actor (no body), answers 200 with data", async () => {
  const refunded = { ...TRANSACTION, status: "Refunded" };
  const { service, calls } = fakeService(ok({ transaction: refunded }));
  const out = await run(
    createTransactionController({ service }).refundTransaction,
    { user: ADMIN_USER, params: { id: "7" }, body: { status: "Paid" } },
  );
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { status: "ok", data: refunded });
  assert.deepEqual(calls, [
    {
      name: "refundTransaction",
      args: ["7", { role: "admin", customerId: null }],
    },
  ]);
});

test("nothing is created, so there is no 201 and no Location header", async () => {
  const { service } = fakeService(ok({ transaction: TRANSACTION }));
  const controller = createTransactionController({ service });
  for (const handler of [
    controller.getTransaction,
    controller.markTransactionPaid,
    controller.refundTransaction,
  ]) {
    const out = await run(handler, {
      user: ADMIN_USER,
      params: { id: "7" },
      body: { paymentMethod: "Cash" },
    });
    assert.equal(out.status, 200);
    assert.deepEqual(out.headers, {});
  }
});

test("each failure type gets its own HTTP status: 400, 401, 403, 404, 409, with the service's message", async () => {
  const expected = {
    validation: 400,
    unauthorized: 401,
    forbidden: 403,
    notFound: 404,
    conflict: 409,
  };
  for (const [type, status] of Object.entries(expected)) {
    const { service } = fakeService({
      ok: false,
      type,
      message: `message for ${type}`,
    });
    const out = await run(
      createTransactionController({ service }).getTransaction,
      { user: STAFF_USER, params: { id: "7" } },
    );
    assert.equal(out.status, status, type);
    assert.deepEqual(
      JSON.parse(JSON.stringify(out.body)),
      { status: "error", message: `message for ${type}` },
      type,
    );
  }
});

test("a validation failure keeps its field errors, and a failure without errors has no errors key", async () => {
  const errors = { paymentMethod: "Payment method is required." };
  const { service } = fakeService({
    ok: false,
    type: "validation",
    message: "Validation failed. Please check the fields.",
    errors,
  });
  const out = await run(
    createTransactionController({ service }).markTransactionPaid,
    { user: STAFF_USER, params: { id: "7" } },
  );
  assert.equal(out.status, 400);
  assert.deepEqual(out.body.errors, errors);

  const second = fakeService({
    ok: false,
    type: "conflict",
    message: "This transaction was already refunded.",
  });
  const plain = await run(
    createTransactionController({ service: second.service }).refundTransaction,
    { user: ADMIN_USER, params: { id: "7" } },
  );
  assert.equal("errors" in JSON.parse(JSON.stringify(plain.body)), false);
});

test("a missing body is passed to the service as it is (the service answers the clean 400), the controller never crashes", async () => {
  const { service, calls } = fakeService({
    ok: false,
    type: "validation",
    message: "Validation failed. Please check the fields.",
    errors: { paymentMethod: "Payment method is required." },
  });
  const out = await run(
    createTransactionController({ service }).markTransactionPaid,
    { user: STAFF_USER, params: { id: "7" }, body: undefined },
  );
  assert.equal(out.status, 400);
  assert.equal(out.error, null);
  assert.equal(calls[0].args[1], undefined);
});

test("the actor comes ONLY from req.user: a role or customerId in the body, query or URL is ignored", async () => {
  const { service, calls } = fakeService(ok({ transaction: TRANSACTION }));
  const controller = createTransactionController({ service });
  await run(controller.refundTransaction, {
    user: STAFF_USER,
    params: { id: "7", role: "admin", customerId: 1 },
    query: { role: "admin", customerId: "1" },
    body: { role: "admin", customerId: 1, actor: { role: "admin" } },
  });
  assert.deepEqual(calls[0].args[1], { role: "staff", customerId: null });
});

test("a user with no customerId reaches the service with customerId null", async () => {
  const { service, calls } = fakeService(ok({ transactions: [] }));
  await run(createTransactionController({ service }).listTransactions, {
    user: { id: 3, role: "customer" },
  });
  assert.deepEqual(calls[0].args[0], { role: "customer", customerId: null });
});

test("no logged-in user: 401 on every handler and the service is never called (a second lock behind the routes' authenticate)", async () => {
  const { service, calls } = fakeService(
    ok({ transactions: [], transaction: TRANSACTION }),
  );
  const controller = createTransactionController({ service });
  for (const name of [
    "listTransactions",
    "getTransaction",
    "markTransactionPaid",
    "refundTransaction",
  ]) {
    const out = await run(controller[name], {
      user: undefined,
      params: { id: "7" },
      body: { paymentMethod: "Cash" },
    });
    assert.equal(out.status, 401, name);
    assert.deepEqual(
      out.body,
      { status: "error", message: "Authentication required. Please log in." },
      name,
    );
  }
  assert.equal(calls.length, 0);
});

test("an unexpected error from the service goes to next(error), nothing is sent to the client", async () => {
  const boom = new Error("ER_ACCESS_DENIED secret-host:3306");
  const { service } = fakeService(boom);
  const controller = createTransactionController({ service });
  for (const [name, options] of [
    ["listTransactions", {}],
    ["getTransaction", { params: { id: "7" } }],
    [
      "markTransactionPaid",
      { params: { id: "7" }, body: { paymentMethod: "Cash" } },
    ],
    ["refundTransaction", { params: { id: "7" } }],
  ]) {
    const out = await run(controller[name], { user: ADMIN_USER, ...options });
    assert.equal(out.error, boom, name);
    assert.equal(out.body, null, name);
    assert.equal(
      out.status,
      200,
      `${name}: the controller set no status of its own`,
    );
  }
});

test("a failure type nobody planned for is treated as a bug: next(error), never a made-up status code", async () => {
  const { service } = fakeService({ ok: false, type: "teapot", message: "x" });
  const out = await run(
    createTransactionController({ service }).getTransaction,
    { user: STAFF_USER, params: { id: "7" } },
  );
  assert.ok(out.error instanceof Error);
  assert.equal(out.body, null);
});

test("the controller exposes exactly the four handlers the routes need", () => {
  const controller = createTransactionController({
    service: fakeService(ok({})).service,
  });
  assert.deepEqual(Object.keys(controller).sort(), [
    "getTransaction",
    "listTransactions",
    "markTransactionPaid",
    "refundTransaction",
  ]);
});
