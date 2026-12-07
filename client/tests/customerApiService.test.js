// Tests the Batch 2B-2 business layer (customerApiService) against a FAKE backend. No real server, database or browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/data/api/apiClient.js";
import { clearToken, saveToken } from "../src/data/storage/tokenStorage.js";
import { toISODate } from "../src/business/utils/format.js";
import * as svc from "../src/business/services/customerApiService.js";

const BASE = "http://localhost:5000/api";
let calls;

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const ok = (data, status = 200) => jsonResponse(status, { status: "ok", data });
const fail = (status, message, errors) =>
  jsonResponse(status, {
    status: "error",
    message,
    ...(errors ? { errors } : {}),
  });

// routes: { "GET /customers": (options) => response, ... }. A call with no route fails the test.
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

const cust = (id, firstName, lastName, extra = {}) => ({
  id,
  firstName,
  lastName,
  contactNumber: "0917 123 4567",
  email: "x@example.com",
  address: "Cebu",
  dateRegistered: "2026-01-05",
  ...extra,
});
const pet = (id, customerId, name) => ({
  id,
  customerId,
  name,
  species: "Dog",
  breed: "Poodle",
  birthDate: "",
  sex: "Male",
  notes: "",
});
const goodForm = (extra = {}) => ({
  firstName: " Maria ",
  lastName: " Santos ",
  contactNumber: " 0917 123 4567 ",
  email: " MARIA@Example.com ",
  address: " Cebu City ",
  ...extra,
});

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("T");
});

// ---- reading the list -----------------------------------------------------------------------------

test("getCustomerList reads customers and pets and returns them extended with fullName, pets and petCount", async () => {
  fakeBackend({
    "GET /customers": () =>
      ok([cust(1, "Maria", "Santos"), cust(2, "Juan", "Dela Cruz")]),
    "GET /pets": () =>
      ok([pet(10, 1, "Mochi"), pet(11, 1, "Biscuit"), pet(12, 2, "Rex")]),
  });
  const list = await svc.getCustomerList();
  assert.equal(list.length, 2);
  assert.deepEqual(
    list.map((c) => c.fullName),
    ["Maria Santos", "Juan Dela Cruz"],
  );
  assert.deepEqual(
    list.map((c) => c.petCount),
    [2, 1],
  );
  assert.deepEqual(
    list[0].pets.map((p) => p.name),
    ["Mochi", "Biscuit"],
  );
  assert.deepEqual(
    list[1].pets.map((p) => p.id),
    [12],
  );
  assert.deepEqual(calls.map((c) => c.key).sort(), [
    "GET /customers",
    "GET /pets",
  ]);
});

test("getCustomerList keeps every backend field as it is and adds only fullName, pets and petCount", async () => {
  const original = cust(1, "Maria", "Santos");
  fakeBackend({
    "GET /customers": () => ok([original]),
    "GET /pets": () => ok([]),
  });
  const [c] = await svc.getCustomerList();
  assert.deepEqual(
    Object.keys(c).sort(),
    [...Object.keys(original), "fullName", "pets", "petCount"].sort(),
  );
  for (const key of Object.keys(original)) assert.equal(c[key], original[key]);
  assert.equal(c.id, 1); // still a number
});

test("a customer with no pets has petCount 0 and an empty pets list", async () => {
  fakeBackend({
    "GET /customers": () =>
      ok([cust(1, "Maria", "Santos"), cust(2, "Juan", "Reyes")]),
    "GET /pets": () => ok([pet(10, 2, "Rex")]),
  });
  const list = await svc.getCustomerList();
  assert.equal(list[0].petCount, 0);
  assert.deepEqual(list[0].pets, []);
  assert.equal(list[1].petCount, 1);
});

test("pets of an unknown owner are ignored, and no customers gives an empty list", async () => {
  fakeBackend({
    "GET /customers": () => ok([cust(1, "Maria", "Santos")]),
    "GET /pets": () => ok([pet(10, 99, "Stray")]),
  });
  assert.equal((await svc.getCustomerList())[0].petCount, 0);
  fakeBackend({ "GET /customers": () => ok([]), "GET /pets": () => ok([]) });
  assert.deepEqual(await svc.getCustomerList(), []);
});

test("getCustomerList only ever reads (no write requests)", async () => {
  fakeBackend({ "GET /customers": () => ok([]), "GET /pets": () => ok([]) });
  await svc.getCustomerList();
  assert.ok(calls.every((c) => c.key.startsWith("GET ")));
});

// ---- failures of the list -------------------------------------------------------------------------

test("a customer API failure is thrown to the page with its status (not swallowed)", async () => {
  fakeBackend({
    "GET /customers": () => fail(500, "Something went wrong on the server."),
    "GET /pets": () => ok([]),
  });
  await assert.rejects(
    () => svc.getCustomerList(),
    (e) =>
      e instanceof ApiError &&
      e.status === 500 &&
      e.message === "Something went wrong on the server.",
  );
});

test("a pet API failure is thrown too; the list is NOT shown with wrong pet counts", async () => {
  fakeBackend({
    "GET /customers": () => ok([cust(1, "Maria", "Santos")]),
    "GET /pets": () => fail(500, "Pets are unavailable."),
  });
  await assert.rejects(
    () => svc.getCustomerList(),
    (e) =>
      e instanceof ApiError &&
      e.status === 500 &&
      e.message === "Pets are unavailable.",
  );
});

test("403 (a customer asking for the whole list), 401 and server down all reach the page as ApiErrors", async () => {
  fakeBackend({
    "GET /customers": () => fail(403, "You do not have permission to do this."),
    "GET /pets": () => ok([]),
  });
  await assert.rejects(
    () => svc.getCustomerList(),
    (e) => e instanceof ApiError && e.status === 403,
  );
  fakeBackend({
    "GET /customers": () =>
      fail(401, "Authentication required. Please log in."),
    "GET /pets": () => ok([]),
  });
  await assert.rejects(
    () => svc.getCustomerList(),
    (e) => e instanceof ApiError && e.status === 401,
  );
  globalThis.fetch = async () => {
    throw new TypeError("network");
  };
  await assert.rejects(
    () => svc.getCustomerList(),
    (e) => e instanceof ApiError && e.status === 0,
  );
});

// ---- one customer ---------------------------------------------------------------------------------

test("getCustomerDetails reads the customer and ONLY their pets (GET /pets?customerId=)", async () => {
  fakeBackend({
    "GET /customers/4": () => ok(cust(4, "Ana", "Lopez")),
    "GET /pets?customerId=4": () =>
      ok([pet(20, 4, "Mimi"), pet(21, 4, "Coco")]),
  });
  const c = await svc.getCustomerDetails(4);
  assert.equal(c.fullName, "Ana Lopez");
  assert.equal(c.petCount, 2);
  assert.deepEqual(
    c.pets.map((p) => p.name),
    ["Mimi", "Coco"],
  );
  assert.deepEqual(calls.map((x) => x.key).sort(), [
    "GET /customers/4",
    "GET /pets?customerId=4",
  ]);
});

test("getCustomerDetails for a customer with no pets gives petCount 0", async () => {
  fakeBackend({
    "GET /customers/4": () => ok(cust(4, "Ana", "Lopez")),
    "GET /pets?customerId=4": () => ok([]),
  });
  const c = await svc.getCustomerDetails(4);
  assert.equal(c.petCount, 0);
  assert.deepEqual(c.pets, []);
});

test("getCustomerDetails: 404, 403 and pet failures are thrown (the backend decides who may read whom)", async () => {
  fakeBackend({
    "GET /customers/9": () => fail(404, "Customer 9 was not found."),
    "GET /pets?customerId=9": () => ok([]),
  });
  await assert.rejects(
    () => svc.getCustomerDetails(9),
    (e) => e instanceof ApiError && e.status === 404,
  );
  fakeBackend({
    "GET /customers/9": () =>
      fail(403, "You do not have permission to do this."),
    "GET /pets?customerId=9": () => ok([]),
  });
  await assert.rejects(
    () => svc.getCustomerDetails(9),
    (e) => e instanceof ApiError && e.status === 403,
  );
  fakeBackend({
    "GET /customers/4": () => ok(cust(4, "Ana", "Lopez")),
    "GET /pets?customerId=4": () => fail(500, "Pets are unavailable."),
  });
  await assert.rejects(
    () => svc.getCustomerDetails(4),
    (e) => e instanceof ApiError && e.status === 500,
  );
});

// ---- create ---------------------------------------------------------------------------------------

test("createCustomer sends clean values (trimmed, lowercase email) and returns the customer with fullName", async () => {
  fakeBackend({
    "POST /customers": (o) =>
      ok({ id: 9, dateRegistered: "2026-11-29", ...JSON.parse(o.body) }, 201),
  });
  const result = await svc.createCustomer(goodForm());
  assert.equal(result.ok, true);
  assert.deepEqual(calls[0].body, {
    firstName: "Maria",
    lastName: "Santos",
    contactNumber: "0917 123 4567",
    email: "maria@example.com",
    address: "Cebu City",
  });
  assert.equal(result.customer.id, 9);
  assert.equal(result.customer.fullName, "Maria Santos");
  assert.equal(result.customer.petCount, undefined); // the page reloads the list for counts
});

test("createCustomer: email and address are optional and are sent as empty text", async () => {
  fakeBackend({
    "POST /customers": (o) =>
      ok({ id: 9, dateRegistered: "2026-11-29", ...JSON.parse(o.body) }, 201),
  });
  const result = await svc.createCustomer(
    goodForm({ email: "", address: undefined }),
  );
  assert.equal(result.ok, true);
  assert.equal(calls[0].body.email, "");
  assert.equal(calls[0].body.address, "");
});

test("createCustomer: an invalid form is refused WITHOUT any request, with field messages", async () => {
  fakeBackend({});
  const result = await svc.createCustomer({
    firstName: "",
    lastName: "",
    contactNumber: "abc",
    email: "nope",
    address: "",
  });
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result.errors).sort(), [
    "contactNumber",
    "email",
    "firstName",
    "lastName",
  ]);
  assert.equal(calls.length, 0);
});

test("createCustomer: the database limits (contact 30, email 255) are checked before sending", async () => {
  fakeBackend({});
  const longEmail = `${"a".repeat(251)}@x.co`; // 256 characters (the limit is 255)
  const r1 = await svc.createCustomer(
    goodForm({ contactNumber: "0917 123 4567 0917 123 4567 12345" }),
  ); // 33 chars, 17 digits
  assert.ok(r1.errors.contactNumber);
  const r2 = await svc.createCustomer(goodForm({ email: longEmail }));
  assert.match(r2.errors.email, /255/);
  assert.equal(calls.length, 0);
});

test("createCustomer: the backend's 400 field errors are shown on the form fields", async () => {
  fakeBackend({
    "POST /customers": () =>
      fail(400, "Validation failed. Please check the fields.", {
        contactNumber:
          "Enter a valid contact number, for example 0917 123 4567.",
        mystery: "x",
      }),
  });
  const result = await svc.createCustomer(goodForm());
  assert.deepEqual(result, {
    ok: false,
    errors: {
      contactNumber: "Enter a valid contact number, for example 0917 123 4567.",
    },
  });
  fakeBackend({
    "POST /customers": () =>
      fail(400, "The request body must be a JSON object.", {
        body: "The request body must be a JSON object.",
      }),
  });
  assert.deepEqual((await svc.createCustomer(goodForm())).errors, {
    general: "The request body must be a JSON object.",
  });
});

test("createCustomer: 403, 500 and server down become a general message (nothing thrown); the backend's message is kept", async () => {
  fakeBackend({
    "POST /customers": () =>
      fail(403, "You do not have permission to do this."),
  });
  assert.deepEqual((await svc.createCustomer(goodForm())).errors, {
    general: "You do not have permission to do this.",
  });
  fakeBackend({
    "POST /customers": () => fail(500, "Something went wrong on the server."),
  });
  assert.equal(
    (await svc.createCustomer(goodForm())).errors.general,
    "Something went wrong on the server.",
  );
  globalThis.fetch = async () => {
    throw new TypeError("network");
  };
  const down = await svc.createCustomer(goodForm());
  assert.equal(down.ok, false);
  assert.match(down.errors.general, /Cannot reach the server/);
});

test("a programming error is NOT hidden as a form message", async () => {
  // a bug before the request (a null form) is thrown...
  await assert.rejects(() => svc.createCustomer(null), TypeError);
  // ...and so is a bug AFTER the request (an answer with no data cannot be turned into a customer): it is not an ApiError
  fakeBackend({
    "POST /customers": () => ok(null, 201),
    "PUT /customers/4": () => ok(null),
  });
  await assert.rejects(() => svc.createCustomer(goodForm()), TypeError);
  await assert.rejects(() => svc.updateCustomer(4, goodForm()), TypeError);
});

// ---- update ---------------------------------------------------------------------------------------

test("updateCustomer PUTs clean values to the numeric id and returns the customer with fullName", async () => {
  fakeBackend({
    "PUT /customers/4": (o) =>
      ok({ id: 4, dateRegistered: "2026-01-05", ...JSON.parse(o.body) }),
  });
  const result = await svc.updateCustomer("4", goodForm({ lastName: "Reyes" }));
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1); // no extra lookups: the backend checks existence and permission
  assert.equal(calls[0].key, "PUT /customers/4");
  assert.equal(calls[0].body.lastName, "Reyes");
  assert.equal(result.customer.fullName, "Maria Reyes");
});

test("updateCustomer: a bad id or an invalid form is refused without a request", async () => {
  fakeBackend({});
  for (const id of ["abc", "0", "-3", "1.5", "", null, undefined]) {
    assert.equal(
      (await svc.updateCustomer(id, goodForm())).errors.general,
      "Customer not found.",
    );
  }
  assert.equal(
    (await svc.updateCustomer(4, goodForm({ firstName: "" }))).errors.firstName,
    "First name is required.",
  );
  assert.equal(calls.length, 0);
});

test("updateCustomer: a customer editing someone else's record gets the backend's 403 as a message", async () => {
  fakeBackend({
    "PUT /customers/5": () =>
      fail(403, "You do not have permission to do this."),
  });
  const result = await svc.updateCustomer(5, goodForm());
  assert.deepEqual(result, {
    ok: false,
    errors: { general: "You do not have permission to do this." },
  });
});

test("updateCustomer: 404 and 400 are mapped", async () => {
  fakeBackend({
    "PUT /customers/4": () => fail(404, "Customer 4 was not found."),
  });
  assert.deepEqual((await svc.updateCustomer(4, goodForm())).errors, {
    general: "Customer 4 was not found.",
  });
  fakeBackend({
    "PUT /customers/4": () =>
      fail(400, "Validation failed. Please check the fields.", {
        email: "Enter a valid email address, for example name@example.com.",
      }),
  });
  assert.equal(
    (await svc.updateCustomer(4, goodForm())).errors.email,
    "Enter a valid email address, for example name@example.com.",
  );
});

// ---- page calculations ----------------------------------------------------------------------------

const sample = () => [
  {
    id: 1,
    fullName: "Maria Santos",
    contactNumber: "0917 123 4567",
    dateRegistered: "2026-01-05",
    petCount: 2,
  },
  {
    id: 12,
    fullName: "Juan Cruz",
    contactNumber: "+63 918 555 0000",
    dateRegistered: "2026-03-01",
    petCount: 0,
  },
  {
    id: 3,
    fullName: "Ana Lopez",
    contactNumber: "0920 000 1111",
    dateRegistered: toISODate(),
    petCount: 1,
  },
];

test("summary numbers come from the list", () => {
  assert.deepEqual(svc.getCustomerSummary(sample()), {
    total: 3,
    newThisMonth: 1,
    withPets: 2,
    totalPets: 3,
  });
  assert.deepEqual(svc.getCustomerSummary([]), {
    total: 0,
    newThisMonth: 0,
    withPets: 0,
    totalPets: 0,
  });
});

test("filterCustomers searches name, numeric id and phone digits", () => {
  const ids = (search) =>
    svc.filterCustomers(sample(), search).map((c) => c.id);
  assert.deepEqual(ids(""), [1, 12, 3]);
  assert.deepEqual(ids(" ana "), [3]); // name, trimmed, case-insensitive
  // A numeric id does not crash. "12" also appears in Maria's phone digits (09171234567), and the old mock search
  // behaves the same: a digits-only search looks at the id AND the phone number.
  assert.deepEqual(ids("12"), [1, 12]);
  assert.deepEqual(ids("0917123"), [1]); // phone with the spaces removed
  assert.deepEqual(ids("63918"), [12]);
  assert.deepEqual(ids("nobody"), []);
});

test("sortCustomers sorts by name, newest and most pets, and does not change the original list", () => {
  const list = sample();
  const names = (sortBy) =>
    svc.sortCustomers(list, sortBy).map((c) => c.fullName);
  assert.deepEqual(names("name"), ["Ana Lopez", "Juan Cruz", "Maria Santos"]);
  assert.deepEqual(names("newest"), ["Ana Lopez", "Juan Cruz", "Maria Santos"]);
  assert.deepEqual(names("pets"), ["Maria Santos", "Ana Lopez", "Juan Cruz"]);
  assert.deepEqual(
    list.map((c) => c.id),
    [1, 12, 3],
  );
  assert.deepEqual(
    svc.CUSTOMER_SORT_OPTIONS.map((o) => o.value),
    ["name", "newest", "pets"],
  );
});

// ---- the logged-in customer's own record (Profile page) -------------------------------------------

test("getMyCustomerRecord: reads only GET /customers/:id, adds fullName, and does not ask for pets", async () => {
  saveToken("TOKEN-1");
  fakeBackend({ "GET /customers/7": () => ok(cust(7, "Maria", "Santos")) });
  const me = await svc.getMyCustomerRecord(7);
  assert.equal(me.fullName, "Maria Santos");
  assert.equal(me.id, 7);
  assert.equal(me.pets, undefined);
  assert.deepEqual(
    calls.map((c) => c.key),
    ["GET /customers/7"],
  );
});

test("getMyCustomerRecord: a missing or invalid id returns null and sends no request", async () => {
  fakeBackend({});
  for (const bad of [null, undefined, "", "abc", 0, -1, 1.5])
    assert.equal(await svc.getMyCustomerRecord(bad), null, String(bad));
  assert.equal(calls.length, 0);
});

test("getMyCustomerRecord: a 403 from the backend is thrown to the caller (not hidden)", async () => {
  fakeBackend({
    "GET /customers/7": () =>
      fail(403, "You do not have permission to do this."),
  });
  await assert.rejects(
    svc.getMyCustomerRecord(7),
    (e) => e instanceof ApiError && e.status === 403,
  );
});

// ---- scope ----------------------------------------------------------------------------------------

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

test("there is no delete support, and the service has exactly the agreed exports", () => {
  assert.equal(svc.deleteCustomer, undefined);
  assert.equal(svc.checkCustomerDeletion, undefined);
  assert.deepEqual(Object.keys(svc).sort(), [
    "CUSTOMER_SORT_OPTIONS",
    "createCustomer",
    "filterCustomers",
    "getCustomerDetails",
    "getCustomerList",
    "getCustomerSummary",
    "getMyCustomerRecord",
    "sortCustomers",
    "updateCustomer",
  ]);
});

test("the real customer service uses the real API repositories and no mock module", async () => {
  await assertNoMockImports(["business/services/customerApiService.js"]);
  await assertImports("business/services/customerApiService.js", [
    "customerApiRepository.js",
    "petApiRepository.js",
  ]);
});
