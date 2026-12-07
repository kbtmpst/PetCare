// Tests the Transactions page business layer (transactionPageService) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
// The service calls the real T5 service and the real repositories, which call fetch(). A fake fetch answers by route.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../src/data/api/apiClient.js";
import { saveToken, clearToken } from "../src/data/storage/tokenStorage.js";
import * as validator from "../src/business/validators/transactionValidator.js";
import * as service from "../src/business/services/transactionPageService.js";

const BASE = "http://localhost:5000/api";
let calls;

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const ok = (data) =>
  jsonResponse(200, {
    status: "ok",
    count: Array.isArray(data) ? data.length : undefined,
    data,
  });
const fail = (status, message, errors) =>
  jsonResponse(status, {
    status: "error",
    message,
    ...(errors ? { errors } : {}),
  });

// routes: { "GET /transactions": (options) => response, ... }. A call with no route fails the test.
function fakeBackend(routes) {
  calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const key = `${options.method} ${url.replace(BASE, "")}`;
    calls.push({
      key,
      body: options.body ? JSON.parse(options.body) : undefined,
    });
    if (!routes[key]) throw new Error(`unexpected request: ${key}`);
    return routes[key](options);
  };
}

const trx = (id, appointmentId, extra = {}) => ({
  id,
  appointmentId,
  serviceName: "Flea & Tick Care",
  amount: 450,
  paymentMethod: "",
  status: "Pending",
  date: "2026-11-30",
  paidDate: "",
  ...extra,
});
const appt = (id, petId, customerId) => ({
  id,
  petId,
  customerId,
  serviceId: 3,
  service: "Full Grooming",
  price: 800,
  status: "Completed",
});
const pet = (id, customerId, name, species = "Dog") => ({
  id,
  customerId,
  name,
  species,
  breed: "Poodle",
});
const cust = (id, firstName, lastName) => ({ id, firstName, lastName });

function listRoutes({ transactions, appointments, pets, customers } = {}) {
  return {
    "GET /transactions": () => ok(transactions ?? [trx(7, 19)]),
    "GET /appointments": () => ok(appointments ?? [appt(19, 5, 4)]),
    "GET /pets": () => ok(pets ?? [pet(5, 4, "Mochi")]),
    "GET /customers": () => ok(customers ?? [cust(4, "Maria", "Santos")]),
  };
}

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

// ---- Exports ---------------------------------------------------------------------------------------------------

test("the service exports exactly the page functions and the two choice lists (no create, delete or get-by-id)", () => {
  assert.deepEqual(Object.keys(service).sort(), [
    "PAYMENT_METHODS",
    "TRANSACTION_STATUSES",
    "canMarkPaid",
    "canRefund",
    "filterTransactions",
    "getTransactionList",
    "getTransactionSummary",
    "markPaid",
    "refund",
  ]);
  for (const forbidden of [
    "createTransaction",
    "updateTransaction",
    "deleteTransaction",
    "getTransactionById",
  ]) {
    assert.equal(service[forbidden], undefined, forbidden);
  }
});

test("the choice lists are exactly the payment methods and statuses of the backend", () => {
  assert.deepEqual(service.PAYMENT_METHODS, ["Cash", "GCash", "Card"]);
  assert.deepEqual(service.TRANSACTION_STATUSES, [
    "Paid",
    "Pending",
    "Refunded",
  ]);
  assert.deepEqual(service.PAYMENT_METHODS, validator.PAYMENT_METHODS);
  assert.deepEqual(
    service.TRANSACTION_STATUSES,
    validator.TRANSACTION_STATUSES,
  );
});

// ---- Which buttons -----------------------------------------------------------------------------------------------

test("canMarkPaid: only a Pending transaction", () => {
  assert.equal(service.canMarkPaid("Pending"), true);
  for (const status of ["Paid", "Refunded", "", undefined, null, "pending"])
    assert.equal(service.canMarkPaid(status), false, String(status));
});

test("canRefund: ONLY an admin, and only for a Paid transaction", () => {
  assert.equal(service.canRefund("Paid", "admin"), true);
  for (const role of [
    "staff",
    "customer",
    "owner",
    "",
    undefined,
    null,
    "Admin",
    "ADMIN",
  ]) {
    assert.equal(
      service.canRefund("Paid", role),
      false,
      `role ${String(role)}`,
    );
  }
  for (const status of ["Pending", "Refunded", "", undefined, null, "paid"]) {
    assert.equal(
      service.canRefund(status, "admin"),
      false,
      `status ${String(status)}`,
    );
  }
  assert.equal(service.canRefund("Paid"), false); // no role at all
});

// ---- getTransactionList: loading and joining ---------------------------------------------------------------------

test("getTransactionList reads the four sources together and joins pet, owner and the service snapshot", async () => {
  fakeBackend(
    listRoutes({
      transactions: [trx(7, 19, { serviceName: "Flea & Tick Care" })],
    }),
  );
  const [row] = await service.getTransactionList();
  assert.deepEqual(calls.map((c) => c.key).sort(), [
    "GET /appointments",
    "GET /customers",
    "GET /pets",
    "GET /transactions",
  ]);
  assert.equal(row.id, 7);
  assert.equal(row.pet, "Mochi");
  assert.equal(row.species, "Dog");
  assert.equal(row.customer, "Maria Santos");
  assert.equal(row.service, "Flea & Tick Care");
  assert.equal(row.serviceName, "Flea & Tick Care");
  assert.equal(row.amount, 450); // the original fields are kept as they were
  assert.equal(typeof row.id, "number");
});

test("all four requests are started before any of them has answered (they run in parallel)", async () => {
  const started = [];
  const release = [];
  const hold = (key, data) => () => {
    started.push(key);
    return new Promise((resolve) => release.push(() => resolve(ok(data))));
  };
  fakeBackend({
    "GET /transactions": hold("t", [trx(7, 19)]),
    "GET /appointments": hold("a", [appt(19, 5, 4)]),
    "GET /pets": hold("p", [pet(5, 4, "Mochi")]),
    "GET /customers": hold("c", [cust(4, "Maria", "Santos")]),
  });
  const pending = service.getTransactionList();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(started.sort(), ["a", "c", "p", "t"]);
  release.forEach((fn) => fn());
  assert.equal((await pending).length, 1);
});

test("the service name is the transaction's own snapshot, not the appointment's current service", async () => {
  fakeBackend(
    listRoutes({
      transactions: [trx(7, 19, { serviceName: "Old Name" })],
      appointments: [{ ...appt(19, 5, 4), service: "New Name" }],
    }),
  );
  assert.equal((await service.getTransactionList())[0].service, "Old Name");
});

test("the owner is the one the appointment was BOOKED with, not the pet's current owner", async () => {
  fakeBackend(
    listRoutes({
      appointments: [appt(19, 5, 4)],
      pets: [pet(5, 9, "Mochi")], // the pet has moved to customer 9
      customers: [cust(4, "Maria", "Santos"), cust(9, "Juan", "Cruz")],
    }),
  );
  assert.equal(
    (await service.getTransactionList())[0].customer,
    "Maria Santos",
  );
});

test("fallbacks: an unknown pet is 'Pet #id', an unknown owner is 'Unknown owner'", async () => {
  fakeBackend(
    listRoutes({
      appointments: [appt(19, 55, 44)],
      pets: [pet(5, 4, "Mochi")],
      customers: [cust(4, "Maria", "Santos")],
    }),
  );
  const [row] = await service.getTransactionList();
  assert.equal(row.pet, "Pet #55");
  assert.equal(row.customer, "Unknown owner");
  assert.equal(row.species, "");
});

test("a transaction whose appointment is missing still shows (Unknown pet, Unknown owner)", async () => {
  fakeBackend(listRoutes({ appointments: [] }));
  const [row] = await service.getTransactionList();
  assert.equal(row.pet, "Unknown pet");
  assert.equal(row.customer, "Unknown owner");
});

test("sorted by date (newest first), then by NUMERIC id (highest first): 10 comes before 9", async () => {
  fakeBackend(
    listRoutes({
      transactions: [
        trx(9, 19, { date: "2026-11-30" }),
        trx(10, 19, { date: "2026-11-30" }),
        trx(2, 19, { date: "2026-12-01" }),
        trx(100, 19, { date: "2026-11-01" }),
      ],
    }),
  );
  assert.deepEqual(
    (await service.getTransactionList()).map((t) => t.id),
    [2, 10, 9, 100],
  );
});

test("an empty list is fine", async () => {
  fakeBackend(listRoutes({ transactions: [] }));
  assert.deepEqual(await service.getTransactionList(), []);
});

test("if ANY of the four requests fails, the whole load fails with that ApiError (no partial data)", async () => {
  for (const [route, status, message] of [
    ["GET /transactions", 500, "Something went wrong on the server."],
    ["GET /appointments", 403, "You do not have permission to do this."],
    ["GET /pets", 500, "Something went wrong on the server."],
    ["GET /customers", 403, "You do not have permission to do this."],
  ]) {
    fakeBackend({ ...listRoutes(), [route]: () => fail(status, message) });
    await assert.rejects(
      () => service.getTransactionList(),
      (error) =>
        error instanceof ApiError &&
        error.status === status &&
        error.message === message,
      route,
    );
  }
});

test("when the server cannot be reached the load fails with status 0", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    () => service.getTransactionList(),
    (error) => error instanceof ApiError && error.status === 0,
  );
});

// ---- Summary and filters -----------------------------------------------------------------------------------------

const LIST = [
  {
    id: 12,
    appointmentId: 30,
    customer: "Maria Santos",
    pet: "Mochi",
    service: "Full Grooming",
    status: "Paid",
    amount: 800,
    date: "2026-11-30",
  },
  {
    id: 7,
    appointmentId: 19,
    customer: "Juan Cruz",
    pet: "Bruno",
    service: "Flea & Tick Care",
    status: "Pending",
    amount: 450,
    date: "2026-11-30",
  },
  {
    id: 3,
    appointmentId: 8,
    customer: "Maria Santos",
    pet: "Pet #55",
    service: "Nail Trim",
    status: "Refunded",
    amount: 200,
    date: "2026-11-01",
  },
  {
    id: 4,
    appointmentId: 9,
    customer: "Ana Reyes",
    pet: "Kiko",
    service: "Bath",
    status: "Paid",
    amount: 300.5,
    date: "2026-11-02",
  },
];

test("summary: revenue is Paid only; pending and refunded are counted and added up separately", () => {
  assert.deepEqual(service.getTransactionSummary(LIST), {
    totalRevenue: 1100.5,
    totalTransactions: 4,
    pendingCount: 1,
    pendingAmount: 450,
    refundedCount: 1,
    refundedAmount: 200,
  });
});

test("summary of an empty list is all zeros", () => {
  assert.deepEqual(service.getTransactionSummary([]), {
    totalRevenue: 0,
    totalTransactions: 0,
    pendingCount: 0,
    pendingAmount: 0,
    refundedCount: 0,
    refundedAmount: 0,
  });
});

test("search works with NUMERIC ids (transaction id and appointment id) without crashing", () => {
  const ids = (search) =>
    service
      .filterTransactions(LIST, { search, status: "", date: "" })
      .map((t) => t.id);
  assert.deepEqual(ids("12"), [12]); // transaction 12
  assert.deepEqual(ids("19"), [7]); // appointment 19
  assert.deepEqual(ids("7"), [7]);
  assert.deepEqual(ids("  7  "), [7]); // spaces are ignored
});

test("search also matches owner, pet and service, ignoring capital letters; 'Pet #55' can be searched", () => {
  const ids = (search) =>
    service
      .filterTransactions(LIST, { search, status: "", date: "" })
      .map((t) => t.id);
  assert.deepEqual(ids("maria"), [12, 3]);
  assert.deepEqual(ids("BRUNO"), [7]);
  assert.deepEqual(ids("flea"), [7]);
  assert.deepEqual(ids("#55"), [3]);
  assert.deepEqual(ids("nothing like this"), []);
});

test("filters: by status, by date, and all together; empty or missing filters filter nothing", () => {
  const ids = (filters) =>
    service.filterTransactions(LIST, filters).map((t) => t.id);
  assert.deepEqual(ids({ search: "", status: "Paid", date: "" }), [12, 4]);
  assert.deepEqual(
    ids({ search: "", status: "", date: "2026-11-30" }),
    [12, 7],
  );
  assert.deepEqual(
    ids({ search: "maria", status: "Paid", date: "2026-11-30" }),
    [12],
  );
  assert.deepEqual(ids({ search: "", status: "", date: "" }), [12, 7, 3, 4]);
  assert.deepEqual(ids({}), [12, 7, 3, 4]);
});

// ---- markPaid ----------------------------------------------------------------------------------------------------

const PAID = trx(7, 19, {
  status: "Paid",
  paymentMethod: "GCash",
  paidDate: "2026-11-30",
});

test("markPaid sends the id and exactly { paymentMethod } and returns { ok: true, transaction }", async () => {
  fakeBackend({ "PATCH /transactions/7/pay": () => ok(PAID) });
  assert.deepEqual(await service.markPaid(7, "GCash"), {
    ok: true,
    transaction: PAID,
  });
  assert.deepEqual(calls, [
    { key: "PATCH /transactions/7/pay", body: { paymentMethod: "GCash" } },
  ]);
});

test("markPaid: an empty or wrong method is refused locally (no request) with the error on the method field", async () => {
  fakeBackend({});
  for (const method of ["", "cash", "Bitcoin", undefined, null]) {
    const result = await service.markPaid(7, method);
    assert.equal(result.ok, false, String(method));
    assert.equal(typeof result.errors.paymentMethod, "string");
    assert.equal(result.errors.general, undefined);
    assert.equal(result.stale, false);
  }
  assert.equal(calls.length, 0);
});

test("markPaid: a backend 400 puts its message on the method field", async () => {
  fakeBackend({
    "PATCH /transactions/7/pay": () =>
      fail(400, "Validation failed. Please check the fields.", {
        paymentMethod: "Payment method is required.",
      }),
  });
  assert.deepEqual(await service.markPaid(7, "Cash"), {
    ok: false,
    errors: { paymentMethod: "Payment method is required." },
    stale: false,
  });
});

test("markPaid: a bad id is refused locally with the id message as a general error (no request)", async () => {
  fakeBackend({});
  const result = await service.markPaid("abc", "Cash");
  assert.equal(result.ok, false);
  assert.equal(
    result.errors.general,
    "The transaction id must be a positive whole number.",
  );
  assert.equal(result.stale, false);
  assert.equal(calls.length, 0);
});

test("markPaid: 404 and 409 are 'stale' and keep the server's exact message", async () => {
  const cases = [
    [404, "Transaction 7 was not found."],
    [409, "A Paid transaction cannot be marked as paid."],
    [409, "A Refunded transaction cannot be marked as paid."],
  ];
  for (const [status, message] of cases) {
    fakeBackend({ "PATCH /transactions/7/pay": () => fail(status, message) });
    assert.deepEqual(
      await service.markPaid(7, "Cash"),
      { ok: false, errors: { general: message }, stale: true },
      `${status} ${message}`,
    );
  }
});

test("markPaid: 403, 500, 401 and an unreachable server keep their messages and are NOT stale", async () => {
  const cases = [
    [403, "You do not have permission to do this."],
    [500, "Something went wrong on the server."],
    [401, "Authentication required. Please log in."],
  ];
  for (const [status, message] of cases) {
    fakeBackend({ "PATCH /transactions/7/pay": () => fail(status, message) });
    assert.deepEqual(
      await service.markPaid(7, "Cash"),
      { ok: false, errors: { general: message }, stale: false },
      String(status),
    );
  }
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const down = await service.markPaid(7, "Cash");
  assert.equal(down.ok, false);
  assert.match(down.errors.general, /Cannot reach the server/);
  assert.equal(down.stale, false);
});

// A fake response whose "ok" cannot be read: request() then throws a plain RangeError, which is NOT an ApiError.
const brokenResponse = () => ({
  json: async () => ({}),
  get ok() {
    throw new RangeError("boom");
  },
});

test("markPaid and refund: an error that is not an ApiError is a bug and is thrown again, not hidden", async () => {
  globalThis.fetch = async () => brokenResponse();
  await assert.rejects(
    () => service.markPaid(7, "Cash"),
    (error) => error instanceof RangeError,
  );
  await assert.rejects(
    () => service.refund(7),
    (error) => error instanceof RangeError,
  );
});

// ---- refund ------------------------------------------------------------------------------------------------------

test("refund sends PATCH /transactions/:id/refund with no body and returns { ok: true, transaction }", async () => {
  const refunded = trx(7, 19, {
    status: "Refunded",
    paymentMethod: "Cash",
    paidDate: "2026-11-30",
  });
  fakeBackend({ "PATCH /transactions/7/refund": () => ok(refunded) });
  assert.deepEqual(await service.refund(7), {
    ok: true,
    transaction: refunded,
  });
  assert.deepEqual(calls, [
    { key: "PATCH /transactions/7/refund", body: undefined },
  ]);
});

test("refund: a bad id is refused locally (no request)", async () => {
  fakeBackend({});
  const result = await service.refund("abc");
  assert.deepEqual(result, {
    ok: false,
    error: "The transaction id must be a positive whole number.",
    stale: false,
  });
  assert.equal(calls.length, 0);
});

test("refund: 404 and 409 are 'stale' and keep the server's exact message", async () => {
  const cases = [
    [404, "Transaction 7 was not found."],
    [
      409,
      "A Pending transaction cannot be refunded. Nothing has been paid yet.",
    ],
    [409, "This transaction was already refunded."],
  ];
  for (const [status, message] of cases) {
    fakeBackend({
      "PATCH /transactions/7/refund": () => fail(status, message),
    });
    assert.deepEqual(
      await service.refund(7),
      { ok: false, error: message, stale: true },
      message,
    );
  }
});

test("refund: a 403 (for example a staff request) keeps the server's message and is not stale", async () => {
  fakeBackend({
    "PATCH /transactions/7/refund": () =>
      fail(403, "You do not have permission to do this."),
  });
  assert.deepEqual(await service.refund(7), {
    ok: false,
    error: "You do not have permission to do this.",
    stale: false,
  });
});

test("refund: a 500 and an unreachable server are reported with their messages", async () => {
  fakeBackend({
    "PATCH /transactions/7/refund": () =>
      fail(500, "Something went wrong on the server."),
  });
  assert.deepEqual(await service.refund(7), {
    ok: false,
    error: "Something went wrong on the server.",
    stale: false,
  });
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const down = await service.refund(7);
  assert.equal(down.ok, false);
  assert.match(down.error, /Cannot reach the server/);
});

// ---- Imports and scope -------------------------------------------------------------------------------------------

test("the service uses the T5 service for transactions and no mock files; it does not touch the old transaction repository", () => {
  const source = readFileSync(
    new URL(
      "../src/business/services/transactionPageService.js",
      import.meta.url,
    ),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  assert.match(source, /from "\.\/transactionApiService\.js"/);
  assert.doesNotMatch(source, /from "\.\/transactionService\.js"/);
  assert.doesNotMatch(
    source,
    /data\/mock|sampleData|repositories\/transactionRepository|transactionApiRepository|appointmentService|appointmentRepository\.js|petRepository\.js|customerRepository\.js/,
  );
  assert.doesNotMatch(source, /presentation\/|react|localStorage|fetch\(/);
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

test("the transactions page service uses the real API sources and no mock module", async () => {
  await assertNoMockImports(["business/services/transactionPageService.js"]);
  await assertImports("business/services/transactionPageService.js", [
    "transactionApiService.js",
    "appointmentApiRepository.js",
    "petApiRepository.js",
    "customerApiRepository.js",
  ]);
});
