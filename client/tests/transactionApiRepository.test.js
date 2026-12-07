// Tests the Transactions data layer (transactionApiRepository) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../src/data/api/apiClient.js";
import {
  saveToken,
  clearToken,
  getToken,
} from "../src/data/storage/tokenStorage.js";
import * as transactionRepo from "../src/data/repositories/transactionApiRepository.js";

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
    calls.push({ url, ...options });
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

// ---- getTransactions -------------------------------------------------------------------------------------------

test("getTransactions reads GET /transactions with the token, sends no body, and returns the list as it is", async () => {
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
  const result = await transactionRepo.getTransactions();
  assert.deepEqual(result, list);
  assert.equal(typeof result[0].id, "number"); // ids stay numbers
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/transactions`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].body, undefined);
});

test("getTransactions returns an empty list when there are no transactions", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", count: 0, data: [] }));
  assert.deepEqual(await transactionRepo.getTransactions(), []);
});

test("getTransactions sends no query string (the backend has no list filters; the page filters the list)", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", count: 0, data: [] }));
  await transactionRepo.getTransactions({ status: "Paid", date: "2026-11-30" });
  assert.equal(calls[0].url, `${BASE}/transactions`);
});

// ---- markTransactionPaid ---------------------------------------------------------------------------------------

test("markTransactionPaid sends PATCH /transactions/:id/pay with exactly { paymentMethod } and returns the transaction", async () => {
  const paid = transaction({
    status: "Paid",
    paymentMethod: "GCash",
    paidDate: "2026-11-30",
  });
  fakeBackend(() => jsonResponse(200, { status: "ok", data: paid }));
  const result = await transactionRepo.markTransactionPaid(7, "GCash");
  assert.deepEqual(result, paid);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/transactions/7/pay`);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].body), { paymentMethod: "GCash" });
  assert.deepEqual(Object.keys(JSON.parse(calls[0].body)), ["paymentMethod"]);
});

test("markTransactionPaid works for every payment method and never sends a paid date, status or amount", async () => {
  for (const method of ["Cash", "GCash", "Card"]) {
    fakeBackend(() =>
      jsonResponse(200, {
        status: "ok",
        data: transaction({ status: "Paid", paymentMethod: method }),
      }),
    );
    await transactionRepo.markTransactionPaid(7, method);
    assert.deepEqual(JSON.parse(calls[0].body), { paymentMethod: method });
  }
});

test("markTransactionPaid encodes the id so it cannot change the URL path", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  await transactionRepo.markTransactionPaid("7/../customers", "Cash");
  assert.equal(calls[0].url, `${BASE}/transactions/7%2F..%2Fcustomers/pay`);
  await transactionRepo.markTransactionPaid("7?x=1", "Cash");
  assert.equal(calls[1].url, `${BASE}/transactions/7%3Fx%3D1/pay`);
});

// ---- refundTransaction -----------------------------------------------------------------------------------------

test("refundTransaction sends PATCH /transactions/:id/refund with the token and NO body, and returns the transaction", async () => {
  const refunded = transaction({
    status: "Refunded",
    paymentMethod: "Cash",
    paidDate: "2026-11-30",
  });
  fakeBackend(() => jsonResponse(200, { status: "ok", data: refunded }));
  const result = await transactionRepo.refundTransaction(7);
  assert.deepEqual(result, refunded);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/transactions/7/refund`);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].headers["Content-Type"], undefined);
});

test("refundTransaction encodes the id in the URL", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  await transactionRepo.refundTransaction("7/x");
  assert.equal(calls[0].url, `${BASE}/transactions/7%2Fx/refund`);
});

// ---- Authorization on every call -------------------------------------------------------------------------------

test("every transaction call sends the saved token, and a different saved token is used when it changes", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: transaction() }));
  await transactionRepo.getTransactions();
  await transactionRepo.markTransactionPaid(7, "Cash");
  await transactionRepo.refundTransaction(7);
  for (const call of calls)
    assert.equal(call.headers.Authorization, "Bearer TOKEN-1", call.url);

  saveToken("TOKEN-2");
  await transactionRepo.getTransactions();
  await transactionRepo.refundTransaction(7);
  assert.equal(calls[3].headers.Authorization, "Bearer TOKEN-2");
  assert.equal(calls[4].headers.Authorization, "Bearer TOKEN-2");
});

// ---- Errors ----------------------------------------------------------------------------------------------------

const allCalls = [
  () => transactionRepo.getTransactions(),
  () => transactionRepo.markTransactionPaid(7, "Cash"),
  () => transactionRepo.refundTransaction(7),
];

test("400 validation errors on mark paid keep their status, message and field errors", async () => {
  const body = {
    status: "error",
    message: "Validation failed. Please check the fields.",
    errors: { paymentMethod: "Payment method is required." },
  };
  fakeBackend(() => jsonResponse(400, body));
  await assert.rejects(
    () => transactionRepo.markTransactionPaid(7, ""),
    (error) =>
      error instanceof ApiError &&
      error.status === 400 &&
      error.message === body.message &&
      error.errors.paymentMethod === "Payment method is required.",
  );
});

test("403 keeps its status and message, on every call (for example staff trying to refund)", async () => {
  for (const call of allCalls) {
    fakeBackend(() =>
      jsonResponse(403, {
        status: "error",
        message: "You do not have permission to do this.",
      }),
    );
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 403 &&
        error.message === "You do not have permission to do this.",
    );
  }
});

test("404 keeps its status and message", async () => {
  fakeBackend(() =>
    jsonResponse(404, {
      status: "error",
      message: "Transaction 99 was not found.",
    }),
  );
  for (const call of [
    () => transactionRepo.markTransactionPaid(99, "Cash"),
    () => transactionRepo.refundTransaction(99),
  ]) {
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.message === "Transaction 99 was not found.",
    );
  }
});

test("409 (a transaction that is not in the right status) keeps its status and message", async () => {
  const cases = [
    [
      () => transactionRepo.markTransactionPaid(7, "Cash"),
      "A Paid transaction cannot be marked as paid.",
    ],
    [
      () => transactionRepo.refundTransaction(7),
      "A Pending transaction cannot be refunded. Nothing has been paid yet.",
    ],
    [
      () => transactionRepo.refundTransaction(7),
      "This transaction was already refunded.",
    ],
  ];
  for (const [call, message] of cases) {
    fakeBackend(() => jsonResponse(409, { status: "error", message }));
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.message === message,
    );
  }
});

test("a 500 keeps its status and the backend's general message", async () => {
  for (const call of allCalls) {
    fakeBackend(() =>
      jsonResponse(500, {
        status: "error",
        message: "Something went wrong on the server.",
      }),
    );
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 500 &&
        error.message === "Something went wrong on the server.",
    );
  }
});

test("a 401 on a transaction call clears the saved token (the existing apiClient behavior)", async () => {
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Authentication required. Please log in.",
    }),
  );
  await assert.rejects(
    () => transactionRepo.getTransactions(),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(getToken(), null);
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

test("an answer that is not JSON becomes an ApiError instead of a crash", async () => {
  fakeBackend(() => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("bad json");
    },
  }));
  await assert.rejects(
    () => transactionRepo.getTransactions(),
    (error) => error instanceof ApiError,
  );
});

// ---- Scope -----------------------------------------------------------------------------------------------------

test("the repository has exactly the three functions: no create, no delete, no get-by-id", () => {
  assert.equal(transactionRepo.deleteTransaction, undefined);
  assert.equal(transactionRepo.createTransaction, undefined);
  assert.equal(transactionRepo.updateTransaction, undefined);
  assert.equal(transactionRepo.getTransactionById, undefined);
  assert.deepEqual(Object.keys(transactionRepo).sort(), [
    "getTransactions",
    "markTransactionPaid",
    "refundTransaction",
  ]);
});

test("the repository only uses the shared API client (no fetch of its own, no business or page imports)", () => {
  const source = readFileSync(
    new URL(
      "../src/data/repositories/transactionApiRepository.js",
      import.meta.url,
    ),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  assert.doesNotMatch(source, /fetch\(/);
  assert.doesNotMatch(source, /localStorage|getToken|Authorization/);
  assert.doesNotMatch(source, /business\/|presentation\/|mock\//);
  const imports = source
    .split("\n")
    .filter((line) => line.startsWith("import "));
  assert.deepEqual(imports, ['import { request } from "../api/apiClient.js";']);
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

test("the real transaction repository depends only on the API client (no mock repository, no sample data)", async () => {
  await assertNoMockImports(["data/repositories/transactionApiRepository.js"]);
  for (const file of ["data/repositories/transactionApiRepository.js"]) {
    assert.deepEqual(
      await importedModulesOf(file),
      ["../api/apiClient.js"],
      file,
    ); // the real repositories use only the API client
  }
});
