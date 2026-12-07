// Tests the Transactions business layer (transactionApiService) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
// The service calls the real repository, which calls fetch(). A fake fetch records every request,
// so "the repository was never called" is checked as "no request was made".
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../src/data/api/apiClient.js";
import { saveToken, clearToken } from "../src/data/storage/tokenStorage.js";
import { PAYMENT_METHODS } from "../src/business/validators/transactionValidator.js";
import * as service from "../src/business/services/transactionApiService.js";

const BASE = "http://localhost:5000/api";
let calls;

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function fakeBackend(handler) {
  calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({
      url,
      method: options.method,
      body: options.body === undefined ? undefined : JSON.parse(options.body),
    });
    return handler(url, options);
  };
}

const transaction = (extra = {}) => ({
  id: 7,
  appointmentId: 19,
  serviceName: "Flea & Tick Care",
  amount: 450,
  paymentMethod: "",
  status: "Pending",
  date: "2026-11-30",
  paidDate: "",
  ...extra,
});

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

const BAD_IDS = [
  undefined,
  null,
  "",
  " ",
  "abc",
  "7abc",
  "0",
  0,
  "-1",
  -1,
  "1.5",
  1.5,
  NaN,
  Infinity,
  "99999999999",
  4294967296,
  [7],
  { id: 7 },
  true,
  "7 ",
  " 7",
  "0x7",
  "1e2",
];
const BAD_METHODS = [
  undefined,
  null,
  "",
  " ",
  "cash",
  "CASH",
  "gcash",
  "Gcash",
  "card",
  " Cash",
  "Cash ",
  "Bitcoin",
  "Check",
  1,
  true,
  ["Cash"],
  { method: "Cash" },
];

// ---- Scope -----------------------------------------------------------------------------------------------------

test("the service exports exactly three functions: getTransactions, markTransactionPaid, refundTransaction", () => {
  assert.deepEqual(Object.keys(service).sort(), [
    "getTransactions",
    "markTransactionPaid",
    "refundTransaction",
  ]);
  for (const name of Object.keys(service))
    assert.equal(typeof service[name], "function", name);
  for (const forbidden of [
    "createTransaction",
    "updateTransaction",
    "deleteTransaction",
    "getTransactionById",
    "getTransactionList",
    "canRefund",
    "canMarkPaid",
  ]) {
    assert.equal(service[forbidden], undefined, forbidden);
  }
});

// ---- getTransactions -------------------------------------------------------------------------------------------

test("getTransactions delegates to GET /transactions and returns the list exactly as the backend sent it", async () => {
  const list = [
    transaction(),
    transaction({
      id: 6,
      status: "Paid",
      paymentMethod: "GCash",
      paidDate: "2026-11-29",
    }),
  ];
  fakeBackend(() => jsonResponse(200, { status: "ok", count: 2, data: list }));
  assert.deepEqual(await service.getTransactions(), list);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/transactions`);
  assert.equal(calls[0].method, "GET");
});

test("getTransactions adds nothing to the records (no names, no totals)", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", count: 1, data: [transaction()] }),
  );
  const [record] = await service.getTransactions();
  assert.deepEqual(
    Object.keys(record).sort(),
    Object.keys(transaction()).sort(),
  );
});

test("getTransactions returns an empty list when there are no transactions", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", count: 0, data: [] }));
  assert.deepEqual(await service.getTransactions(), []);
});

// ---- markTransactionPaid ---------------------------------------------------------------------------------------

test("markTransactionPaid sends PATCH /transactions/:id/pay with exactly { paymentMethod } and returns the transaction", async () => {
  const paid = transaction({
    status: "Paid",
    paymentMethod: "GCash",
    paidDate: "2026-11-30",
  });
  fakeBackend(() => jsonResponse(200, { status: "ok", data: paid }));
  assert.deepEqual(await service.markTransactionPaid(7, "GCash"), paid);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/transactions/7/pay`);
  assert.equal(calls[0].method, "PATCH");
  assert.deepEqual(calls[0].body, { paymentMethod: "GCash" });
});

test("all three valid payment methods are accepted, and the accepted list is exactly Cash, GCash and Card", async () => {
  assert.deepEqual(PAYMENT_METHODS, ["Cash", "GCash", "Card"]); // the existing validator list, which this service must match
  for (const method of ["Cash", "GCash", "Card"]) {
    fakeBackend(() =>
      jsonResponse(200, {
        status: "ok",
        data: transaction({ status: "Paid", paymentMethod: method }),
      }),
    );
    const result = await service.markTransactionPaid(7, method);
    assert.equal(result.paymentMethod, method);
    assert.deepEqual(calls[0].body, { paymentMethod: method });
  }
});

test('a text id like "7" is accepted and sent as the number 7 in the URL', async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  await service.markTransactionPaid("7", "Cash");
  await service.markTransactionPaid(4294967295, "Cash");
  assert.equal(calls[0].url, `${BASE}/transactions/7/pay`);
  assert.equal(calls[1].url, `${BASE}/transactions/4294967295/pay`);
});

test("invalid payment methods are refused with a 400 ApiError (field error on paymentMethod) and NO request is made", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  for (const method of BAD_METHODS) {
    await assert.rejects(
      () => service.markTransactionPaid(7, method),
      (error) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.message === "Validation failed. Please check the fields." &&
        typeof error.errors.paymentMethod === "string" &&
        error.errors.paymentMethod.includes("Cash, GCash, Card") &&
        error.errors.id === undefined,
      `method ${JSON.stringify(method)}`,
    );
  }
  assert.equal(calls.length, 0);
});

test("invalid ids are refused on mark paid with a 400 ApiError (field error on id) and NO request is made", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  for (const id of BAD_IDS) {
    await assert.rejects(
      () => service.markTransactionPaid(id, "Cash"),
      (error) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.message === "Validation failed. Please check the fields." &&
        typeof error.errors.id === "string",
      `id ${JSON.stringify(id)}`,
    );
  }
  assert.equal(calls.length, 0);
});

test("the id is checked before the payment method (a bad id with a bad method reports the id)", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  await assert.rejects(
    () => service.markTransactionPaid("abc", "Bitcoin"),
    (error) =>
      error.status === 400 &&
      error.errors.id !== undefined &&
      error.errors.paymentMethod === undefined,
  );
  assert.equal(calls.length, 0);
});

// ---- refundTransaction -----------------------------------------------------------------------------------------

test("refundTransaction sends PATCH /transactions/:id/refund with no body and returns the transaction", async () => {
  const refunded = transaction({
    status: "Refunded",
    paymentMethod: "Cash",
    paidDate: "2026-11-30",
  });
  fakeBackend(() => jsonResponse(200, { status: "ok", data: refunded }));
  assert.deepEqual(await service.refundTransaction(7), refunded);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/transactions/7/refund`);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].body, undefined);
});

test("refundTransaction accepts a text id and sends it as a number", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  await service.refundTransaction("12");
  assert.equal(calls[0].url, `${BASE}/transactions/12/refund`);
});

test("invalid ids are refused on refund with a 400 ApiError (field error on id) and NO request is made", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  for (const id of BAD_IDS) {
    await assert.rejects(
      () => service.refundTransaction(id),
      (error) =>
        error instanceof ApiError &&
        error.status === 400 &&
        typeof error.errors.id === "string",
      `id ${JSON.stringify(id)}`,
    );
  }
  assert.equal(calls.length, 0);
});

// ---- The service does not repeat the backend's rules ------------------------------------------------------------

test("the service does not decide status rules: it sends the request and lets the backend answer", async () => {
  // The service has no idea what status the transaction has. A "Paid" transaction is simply sent, and the backend decides.
  fakeBackend(() =>
    jsonResponse(409, {
      status: "error",
      message: "A Paid transaction cannot be marked as paid.",
    }),
  );
  await assert.rejects(
    () => service.markTransactionPaid(8, "Cash"),
    (error) => error.status === 409,
  );
  fakeBackend(() =>
    jsonResponse(409, {
      status: "error",
      message: "This transaction was already refunded.",
    }),
  );
  await assert.rejects(
    () => service.refundTransaction(9),
    (error) => error.status === 409,
  );
  assert.equal(calls.length, 1); // each attempt reached the backend (no local status or role check)
});

// ---- Errors are preserved ---------------------------------------------------------------------------------------

const allCalls = [
  () => service.getTransactions(),
  () => service.markTransactionPaid(7, "Cash"),
  () => service.refundTransaction(7),
];

test("backend errors keep their ApiError type, status, message and field errors, on every call", async () => {
  const cases = [
    [
      400,
      "Validation failed. Please check the fields.",
      { paymentMethod: "Payment method is required." },
    ],
    [401, "Authentication required. Please log in.", undefined],
    [403, "You do not have permission to do this.", undefined],
    [404, "Transaction 99 was not found.", undefined],
    [
      409,
      "A Pending transaction cannot be refunded. Nothing has been paid yet.",
      undefined,
    ],
    [500, "Something went wrong on the server.", undefined],
  ];
  for (const [status, message, errors] of cases) {
    for (const call of allCalls) {
      fakeBackend(() =>
        jsonResponse(status, {
          status: "error",
          message,
          ...(errors ? { errors } : {}),
        }),
      );
      await assert.rejects(
        call,
        (error) =>
          error instanceof ApiError &&
          error.status === status &&
          error.message === message &&
          JSON.stringify(error.errors) === JSON.stringify(errors),
        `${status}`,
      );
    }
  }
});

test("the very same error object is passed on (nothing is wrapped or replaced by a generic message)", async () => {
  fakeBackend(() =>
    jsonResponse(403, {
      status: "error",
      message: "You do not have permission to do this.",
    }),
  );
  let first = null;
  await assert.rejects(
    () => service.refundTransaction(7),
    (error) => {
      first = error;
      return true;
    },
  );
  assert.equal(first.message, "You do not have permission to do this.");
  assert.equal(first.name, "ApiError");
});

test("when the server cannot be reached the error has status 0, on every call", async () => {
  fakeBackend(() => {
    throw new TypeError("fetch failed");
  });
  for (const call of allCalls) {
    await assert.rejects(
      call,
      (error) => error instanceof ApiError && error.status === 0,
    );
  }
});

// ---- Imports ---------------------------------------------------------------------------------------------------

test("the service imports only the T4 repository and ApiError: no mock, no validator, no page, no other repository", () => {
  const source = readFileSync(
    new URL(
      "../src/business/services/transactionApiService.js",
      import.meta.url,
    ),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  const imports = source
    .split("\n")
    .filter((line) => line.startsWith("import "));
  assert.deepEqual(imports, [
    'import * as transactionApiRepository from "../../data/repositories/transactionApiRepository.js";',
    'import { ApiError } from "../../data/api/apiClient.js";',
  ]);
  assert.doesNotMatch(
    source,
    /mock|sampleData|presentation\/|react|useState|localStorage|fetch\(/i,
  );
  assert.doesNotMatch(source, /appointment|petApi|customerApi|serviceApi/);
});

// ---- 8A: the integrated code must not depend on the old mock modules ------------------------------------------------
// A mock module = sample data, the id generator, or one of the old mock repositories / services
// (customerRepository.js, petService.js, ...). The real ones have "Api" in the name (customerApiRepository.js ...).
const MOCK_MODULE =
  /data\/mock\/|data\/database\/idGenerator|\/(appointment|customer|pet|service|transaction)(Repository|Service)\.js$/;

// The paths a source file imports (static, re-exported and dynamic), read from the text so it works without a browser.
async function importedModulesOf(relativePath) {
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(
    new URL(`../src/${relativePath}`, import.meta.url),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .replace(/^\s*\/\/.*$/gm, "");
  const found = [];
  for (const match of text.matchAll(
    /^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm,
  ))
    found.push(match[1]);
  for (const match of text.matchAll(/^\s*import\s+["']([^"']+)["']/gm))
    found.push(match[1]);
  for (const match of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g))
    found.push(match[1]);
  return found;
}

// Checks every listed file: none imports a mock module. Also proves the pattern itself still recognises a mock.
async function assertNoMockImports(files) {
  assert.ok(MOCK_MODULE.test("../../data/repositories/petRepository.js"));
  assert.ok(MOCK_MODULE.test("./transactionService.js"));
  assert.ok(
    MOCK_MODULE.test("../mock/sampleData.js") ||
      MOCK_MODULE.test("../data/mock/sampleData.js"),
  );
  assert.equal(
    MOCK_MODULE.test("../../data/repositories/petApiRepository.js"),
    false,
  );
  for (const file of files) {
    const imports = await importedModulesOf(file);
    assert.ok(
      imports.length > 0,
      `${file}: no imports were found (the check would prove nothing)`,
    );
    for (const path of imports)
      assert.doesNotMatch(path, MOCK_MODULE, `${file} imports ${path}`);
  }
}

// Does this file import something whose path contains one of these pieces?
async function assertImports(file, pieces) {
  const imports = await importedModulesOf(file);
  for (const piece of pieces)
    assert.ok(
      imports.some((path) => path.includes(piece)),
      `${file} should import ${piece}`,
    );
}

test("the real transaction service uses the real transaction repository and no mock module", async () => {
  await assertNoMockImports(["business/services/transactionApiService.js"]);
  await assertImports("business/services/transactionApiService.js", [
    "transactionApiRepository.js",
  ]);
});
