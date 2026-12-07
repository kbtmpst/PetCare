// Tests the Batch 2B-1 data layer (customerApiRepository + petApiRepository) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/data/api/apiClient.js";
import {
  saveToken,
  clearToken,
  getToken,
} from "../src/data/storage/tokenStorage.js";
import * as customerRepo from "../src/data/repositories/customerApiRepository.js";
import * as petRepo from "../src/data/repositories/petApiRepository.js";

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

const customer = (extra = {}) => ({
  id: 4,
  firstName: "Maria",
  lastName: "Santos",
  contactNumber: "0917 123 4567",
  email: "maria@example.com",
  address: "Cebu City",
  dateRegistered: "2026-11-26",
  ...extra,
});
const pet = (extra = {}) => ({
  id: 7,
  customerId: 4,
  name: "Mochi",
  species: "Dog",
  breed: "Shih Tzu",
  birthDate: "2024-03-15",
  sex: "Female",
  notes: "",
  ...extra,
});
const fields = {
  firstName: "Maria",
  lastName: "Santos",
  contactNumber: "0917 123 4567",
  email: "maria@example.com",
  address: "Cebu City",
};

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

// ---------------------------------------------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------------------------------------------

test("getCustomers reads GET /customers with the token and returns the data list", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", count: 1, data: [customer()] }),
  );
  const list = await customerRepo.getCustomers();
  assert.deepEqual(list, [customer()]);
  assert.equal(calls[0].url, `${BASE}/customers`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].body, undefined);
});

test("getCustomers sends ?search= only for a non-empty text, and encodes it", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", count: 0, data: [] }));
  await customerRepo.getCustomers({ search: "maria santos" });
  await customerRepo.getCustomers({ search: "50% & more?" });
  await customerRepo.getCustomers({ search: "" });
  await customerRepo.getCustomers({});
  await customerRepo.getCustomers({ search: 123 }); // not text: ignored
  assert.equal(calls[0].url, `${BASE}/customers?search=maria%20santos`);
  assert.equal(calls[1].url, `${BASE}/customers?search=50%25%20%26%20more%3F`);
  assert.equal(calls[2].url, `${BASE}/customers`);
  assert.equal(calls[3].url, `${BASE}/customers`);
  assert.equal(calls[4].url, `${BASE}/customers`);
});

test("getCustomerById reads GET /customers/:id with the token", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", data: customer({ id: 7 }) }),
  );
  const found = await customerRepo.getCustomerById(7);
  assert.equal(found.id, 7);
  assert.equal(calls[0].url, `${BASE}/customers/7`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
});

test("getCustomerById encodes the id, so an odd value cannot change the path", async () => {
  fakeBackend(() =>
    jsonResponse(404, {
      status: "error",
      message: "Customer 1/2 was not found.",
    }),
  );
  await assert.rejects(() => customerRepo.getCustomerById("1/2"), ApiError);
  assert.equal(calls[0].url, `${BASE}/customers/1%2F2`);
});

test("createCustomer POSTs the fields to /customers with the token and returns the created customer", async () => {
  fakeBackend((url, options) =>
    jsonResponse(201, {
      status: "ok",
      data: customer({ id: 9, ...JSON.parse(options.body) }),
    }),
  );
  const created = await customerRepo.createCustomer(fields);
  assert.equal(created.id, 9);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, `${BASE}/customers`);
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.deepEqual(JSON.parse(calls[0].body), fields);
});

test("updateCustomer PUTs the fields to /customers/:id with the token and returns the updated customer", async () => {
  const changed = { ...fields, lastName: "Reyes", email: "" };
  fakeBackend((url, options) =>
    jsonResponse(200, {
      status: "ok",
      data: customer({ ...JSON.parse(options.body) }),
    }),
  );
  const updated = await customerRepo.updateCustomer(4, changed);
  assert.equal(updated.lastName, "Reyes");
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, `${BASE}/customers/4`);
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.deepEqual(JSON.parse(calls[0].body), changed);
});

test("there is no delete function (the backend has no DELETE /customers)", () => {
  assert.equal(customerRepo.deleteCustomer, undefined);
  assert.deepEqual(Object.keys(customerRepo).sort(), [
    "createCustomer",
    "getCustomerById",
    "getCustomers",
    "updateCustomer",
  ]);
});

test("a 400 validation error keeps its status, message and field errors", async () => {
  fakeBackend(() =>
    jsonResponse(400, {
      status: "error",
      message: "Validation failed. Please check the fields.",
      errors: {
        contactNumber:
          "Enter a valid contact number, for example 0917 123 4567.",
      },
    }),
  );
  await assert.rejects(
    () => customerRepo.createCustomer({ ...fields, contactNumber: "abc" }),
    (error) =>
      error instanceof ApiError &&
      error.status === 400 &&
      error.message === "Validation failed. Please check the fields." &&
      error.errors.contactNumber ===
        "Enter a valid contact number, for example 0917 123 4567.",
  );
});

test("a 404 not found keeps its status and message", async () => {
  fakeBackend(() =>
    jsonResponse(404, {
      status: "error",
      message: "Customer 999 was not found.",
    }),
  );
  await assert.rejects(
    () => customerRepo.updateCustomer(999, fields),
    (error) =>
      error instanceof ApiError &&
      error.status === 404 &&
      error.message === "Customer 999 was not found.",
  );
  assert.equal(calls[0].url, `${BASE}/customers/999`);
});

test("a 403 (a customer listing all customers, or opening someone else's record) is an ApiError with status 403", async () => {
  fakeBackend(() =>
    jsonResponse(403, {
      status: "error",
      message: "You do not have permission to do this.",
    }),
  );
  await assert.rejects(
    () => customerRepo.getCustomers(),
    (error) => error instanceof ApiError && error.status === 403,
  );
  await assert.rejects(
    () => customerRepo.getCustomerById(5),
    (error) => error instanceof ApiError && error.status === 403,
  );
  await assert.rejects(
    () => customerRepo.createCustomer(fields),
    (error) => error instanceof ApiError && error.status === 403,
  );
  assert.equal(getToken(), "TOKEN-1"); // a 403 is "not allowed", not "not logged in": the login stays
});

test("a 401 is an ApiError with status 401 and the saved login is cleared", async () => {
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Authentication required. Please log in.",
    }),
  );
  await assert.rejects(
    () => customerRepo.getCustomers(),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(getToken(), null);
});

test("server unreachable is an ApiError with status 0", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("network down");
  };
  await assert.rejects(
    () => customerRepo.getCustomers(),
    (error) => error instanceof ApiError && error.status === 0,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Pets (read-only in 2B)
// ---------------------------------------------------------------------------------------------------------------

test("getPets reads GET /pets with the token and returns the data list", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", count: 1, data: [pet()] }),
  );
  const list = await petRepo.getPets();
  assert.deepEqual(list, [pet()]);
  assert.equal(calls[0].url, `${BASE}/pets`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].body, undefined);
});

test("getPets sends only the filters that were given, encoded, and ignores empty ones", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", count: 0, data: [] }));
  await petRepo.getPets({ customerId: 4 });
  await petRepo.getPets({ customerId: "4", search: "mo chi" });
  await petRepo.getPets({ search: "a&b" });
  await petRepo.getPets({ customerId: "", search: "" });
  await petRepo.getPets({ customerId: null });
  await petRepo.getPets({});
  assert.equal(calls[0].url, `${BASE}/pets?customerId=4`);
  assert.equal(calls[1].url, `${BASE}/pets?customerId=4&search=mo%20chi`);
  assert.equal(calls[2].url, `${BASE}/pets?search=a%26b`);
  assert.equal(calls[3].url, `${BASE}/pets`);
  assert.equal(calls[4].url, `${BASE}/pets`);
  assert.equal(calls[5].url, `${BASE}/pets`);
});

test("pet repository exposes getPets, getPetById, createPet and updatePet, and no delete (Batch 2C-1)", () => {
  assert.deepEqual(Object.keys(petRepo).sort(), [
    "createPet",
    "getPetById",
    "getPets",
    "updatePet",
  ]);
});

test("pet backend errors keep their status and message (400 bad filter, 403 customer without a profile)", async () => {
  fakeBackend(() =>
    jsonResponse(400, {
      status: "error",
      message: "Validation failed. Please check the fields.",
      errors: {
        customerId: "The customerId filter must be a positive whole number.",
      },
    }),
  );
  await assert.rejects(
    () => petRepo.getPets({ customerId: "abc" }),
    (error) =>
      error instanceof ApiError &&
      error.status === 400 &&
      error.errors.customerId.includes("positive whole number"),
  );
  fakeBackend(() =>
    jsonResponse(403, {
      status: "error",
      message: "You do not have permission to do this.",
    }),
  );
  await assert.rejects(
    () => petRepo.getPets(),
    (error) => error instanceof ApiError && error.status === 403,
  );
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

test("the real customer and pet repositories depend only on the API client (no mock repository, no sample data)", async () => {
  await assertNoMockImports([
    "data/repositories/customerApiRepository.js",
    "data/repositories/petApiRepository.js",
  ]);
  for (const file of [
    "data/repositories/customerApiRepository.js",
    "data/repositories/petApiRepository.js",
  ]) {
    assert.deepEqual(
      await importedModulesOf(file),
      ["../api/apiClient.js"],
      file,
    ); // the real repositories use only the API client
  }
});
