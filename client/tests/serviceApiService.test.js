// Tests the Batch 2A business layer (serviceApiService) against a FAKE backend. No real server, database or browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { clearToken, saveToken } from "../src/data/storage/tokenStorage.js";
import * as svc from "../src/business/services/serviceApiService.js";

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

// routes: { "GET /services": () => response, ... }. A call with no route fails the test.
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

const rec = (id, name, extra = {}) => ({
  id,
  name,
  description: "d",
  price: 500,
  durationMinutes: 60,
  active: true,
  ...extra,
});
const goodForm = (extra = {}) => ({
  name: " Grooming ",
  description: " Bath ",
  price: "500",
  durationMinutes: "60",
  status: "Active",
  ...extra,
});

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("T");
});

// ---- who may manage -------------------------------------------------------------------------------

test("only the admin may manage services", () => {
  assert.equal(svc.canManageServices("admin"), true);
  for (const role of [
    "staff",
    "customer",
    undefined,
    null,
    "",
    "Admin",
    "ADMIN",
  ])
    assert.equal(svc.canManageServices(role), false);
});

// ---- reading --------------------------------------------------------------------------------------

test("getServiceList maps active -> status, counts appointments per service (all statuses), sorts A-Z", async () => {
  fakeBackend({
    "GET /services": () =>
      ok([
        rec(1, "Nail trim", { active: false }),
        rec(2, "Bath"),
        rec(3, "Dental"),
      ]),
    "GET /appointments": () =>
      ok([
        { id: 1, serviceId: 2, status: "Pending" },
        { id: 2, serviceId: 2, status: "Cancelled" },
        { id: 3, serviceId: 1, status: "Completed" },
      ]),
  });
  const list = await svc.getServiceList();
  assert.deepEqual(
    list.map((s) => s.name),
    ["Bath", "Dental", "Nail trim"],
  );
  assert.deepEqual(
    list.map((s) => s.appointmentCount),
    [2, 0, 1],
  );
  assert.deepEqual(
    list.map((s) => s.status),
    ["Active", "Active", "Inactive"],
  );
  assert.equal(list[0].price, 500);
  assert.deepEqual(calls.map((c) => c.key).sort(), [
    "GET /appointments",
    "GET /services",
  ]);
});

test("getServiceList only ever reads (no write requests)", async () => {
  fakeBackend({
    "GET /services": () => ok([]),
    "GET /appointments": () => ok([]),
  });
  assert.deepEqual(await svc.getServiceList(), []);
  assert.ok(calls.every((c) => c.key.startsWith("GET ")));
});

test("getServiceList lets an error reach the page (server down / refused)", async () => {
  fakeBackend({
    "GET /services": () => fail(500, "Something went wrong."),
    "GET /appointments": () => ok([]),
  });
  await assert.rejects(
    () => svc.getServiceList(),
    (e) => e.status === 500,
  );
  globalThis.fetch = async () => {
    throw new TypeError("network");
  };
  await assert.rejects(
    () => svc.getServiceList(),
    (e) => e.status === 0,
  );
});

test("summary and filters work on the page list", () => {
  const list = [
    {
      id: 1,
      name: "Bath",
      description: "Warm",
      price: 300,
      active: true,
      status: "Active",
    },
    {
      id: 12,
      name: "Dental",
      description: null,
      price: 501,
      active: false,
      status: "Inactive",
    },
  ];
  assert.deepEqual(svc.getServiceSummary(list), {
    total: 2,
    active: 1,
    inactive: 1,
    averagePrice: 401,
  });
  assert.deepEqual(svc.getServiceSummary([]), {
    total: 0,
    active: 0,
    inactive: 0,
    averagePrice: 0,
  });
  assert.deepEqual(
    svc
      .filterServices(list, { search: "", status: "Inactive" })
      .map((s) => s.id),
    [12],
  );
  assert.deepEqual(
    svc.filterServices(list, { search: " WARM ", status: "" }).map((s) => s.id),
    [1],
  );
  assert.deepEqual(
    svc.filterServices(list, { search: "12", status: "" }).map((s) => s.id),
    [12],
  ); // search by id; null description is safe
});

// ---- create ---------------------------------------------------------------------------------------

test("createService (admin) sends clean values with active:boolean and returns a page service", async () => {
  fakeBackend({
    "POST /services": (o) => ok({ id: 9, ...JSON.parse(o.body) }, 201),
  });
  const result = await svc.createService(
    goodForm({ status: "Inactive" }),
    "admin",
  );
  assert.equal(result.ok, true);
  assert.deepEqual(calls[0].body, {
    name: "Grooming",
    description: "Bath",
    price: 500,
    durationMinutes: 60,
    active: false,
  });
  assert.equal(typeof calls[0].body.price, "number");
  assert.equal(result.service.status, "Inactive");
  assert.equal(result.service.appointmentCount, 0);
  assert.equal(calls[0].body.status, undefined);
});

test("createService by staff or customer is refused WITHOUT any request", async () => {
  fakeBackend({});
  for (const role of ["staff", "customer", undefined]) {
    const result = await svc.createService(goodForm(), role);
    assert.equal(result.ok, false);
    assert.equal(
      result.errors.general,
      "Only an administrator can change services.",
    );
  }
  assert.equal(calls.length, 0);
});

test("createService: an invalid form is refused WITHOUT any request, with field messages", async () => {
  fakeBackend({});
  const result = await svc.createService(
    {
      name: "",
      description: "",
      price: "-1",
      durationMinutes: "1.5",
      status: "",
    },
    "admin",
  );
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result.errors).sort(), [
    "durationMinutes",
    "name",
    "price",
    "status",
  ]);
  assert.equal(calls.length, 0);
});

test("createService: a price with 3 decimals or an exponent is refused before sending", async () => {
  fakeBackend({});
  for (const price of ["10.123", "1e3"]) {
    const result = await svc.createService(goodForm({ price }), "admin");
    assert.equal(result.ok, false);
    assert.match(result.errors.price, /2 decimal places/);
  }
  for (const price of ["19.99", "650", "0"]) {
    fakeBackend({
      "POST /services": (o) => ok({ id: 1, ...JSON.parse(o.body) }, 201),
    });
    assert.equal(
      (await svc.createService(goodForm({ price }), "admin")).ok,
      true,
    );
  }
});

test("createService: duplicate name (409) shows the backend message on the name field", async () => {
  fakeBackend({
    "POST /services": () =>
      fail(409, "A service with this name already exists.", {
        name: "A service with this name already exists.",
      }),
  });
  const result = await svc.createService(goodForm(), "admin");
  assert.deepEqual(result, {
    ok: false,
    errors: { name: "A service with this name already exists." },
  });
});

test("backend field 'active' is shown on the form's 'status' field; unknown fields fall back to a general message", async () => {
  fakeBackend({
    "POST /services": () =>
      fail(400, "Validation failed.", {
        active: "active must be true or false.",
      }),
  });
  assert.deepEqual((await svc.createService(goodForm(), "admin")).errors, {
    status: "active must be true or false.",
  });
  fakeBackend({
    "POST /services": () => fail(400, "Validation failed.", { mystery: "x" }),
  });
  assert.deepEqual((await svc.createService(goodForm(), "admin")).errors, {
    general: "Validation failed.",
  });
  fakeBackend({ "POST /services": () => fail(400, "Bad request.") });
  assert.deepEqual((await svc.createService(goodForm(), "admin")).errors, {
    general: "Bad request.",
  });
});

test("createService: 403, server down and 500 become a general message (nothing thrown)", async () => {
  fakeBackend({ "POST /services": () => fail(403, "Forbidden.") });
  assert.equal(
    (await svc.createService(goodForm(), "admin")).errors.general,
    "Only an administrator can change services.",
  );
  fakeBackend({
    "POST /services": () => fail(500, "Something went wrong on the server."),
  });
  assert.equal(
    (await svc.createService(goodForm(), "admin")).errors.general,
    "Something went wrong on the server.",
  );
  globalThis.fetch = async () => {
    throw new TypeError("network");
  };
  const down = await svc.createService(goodForm(), "admin");
  assert.equal(down.ok, false);
  assert.match(down.errors.general, /Cannot reach the server/);
});

test("a programming error is NOT hidden as a form message", async () => {
  // a bug in OUR code (here: a null form instead of an object) is thrown, not turned into a form message
  await assert.rejects(() => svc.createService(null, "admin"), TypeError);
});

// ---- update ---------------------------------------------------------------------------------------

test("updateService (admin) PUTs to the numeric id with active:boolean", async () => {
  fakeBackend({
    "PUT /services/4": (o) => ok({ id: 4, ...JSON.parse(o.body) }),
  });
  const result = await svc.updateService(
    "4",
    goodForm({ status: "Inactive" }),
    "admin",
  );
  assert.equal(result.ok, true);
  assert.equal(calls[0].key, "PUT /services/4");
  assert.equal(calls[0].body.active, false);
  assert.equal(result.service.status, "Inactive");
  assert.equal(calls.length, 1); // no extra lookups: the backend checks duplicates and existence
});

test("updateService: staff refused, bad id refused, invalid form refused, all without a request", async () => {
  fakeBackend({});
  assert.equal(
    (await svc.updateService(4, goodForm(), "staff")).errors.general,
    "Only an administrator can change services.",
  );
  for (const id of ["abc", "0", "-3", "1.5", "", null, undefined]) {
    assert.equal(
      (await svc.updateService(id, goodForm(), "admin")).errors.general,
      "Service not found.",
    );
  }
  assert.equal(
    (await svc.updateService(4, goodForm({ name: "" }), "admin")).errors.name,
    "Service name is required.",
  );
  assert.equal(calls.length, 0);
});

test("updateService: 404, 409 and 400 are mapped", async () => {
  fakeBackend({
    "PUT /services/4": () => fail(404, "Service 4 was not found."),
  });
  assert.match(
    (await svc.updateService(4, goodForm(), "admin")).errors.general,
    /Service not found/,
  );
  fakeBackend({
    "PUT /services/4": () =>
      fail(409, "A service with this name already exists.", {
        name: "A service with this name already exists.",
      }),
  });
  assert.equal(
    (await svc.updateService(4, goodForm(), "admin")).errors.name,
    "A service with this name already exists.",
  );
  fakeBackend({
    "PUT /services/4": () =>
      fail(400, "Validation failed.", { price: "Price cannot be negative." }),
  });
  assert.equal(
    (await svc.updateService(4, goodForm(), "admin")).errors.price,
    "Price cannot be negative.",
  );
});

// ---- on / off -------------------------------------------------------------------------------------

test("setServiceStatus PATCHes { active } and maps the answer back to a status", async () => {
  fakeBackend({
    "PATCH /services/2/status": (o) =>
      ok(rec(2, "Bath", { active: JSON.parse(o.body).active })),
  });
  const off = await svc.setServiceStatus(2, "Inactive", "admin");
  assert.deepEqual(calls[0].body, { active: false });
  assert.equal(off.service.status, "Inactive");
  const on = await svc.setServiceStatus(2, "Active", "admin");
  assert.deepEqual(calls[1].body, { active: true });
  assert.equal(on.service.status, "Active");
});

test("setServiceStatus: staff, bad id and bad status are refused without a request; 403 is mapped", async () => {
  fakeBackend({});
  assert.equal((await svc.setServiceStatus(2, "Inactive", "staff")).ok, false);
  assert.equal(
    (await svc.setServiceStatus("x", "Inactive", "admin")).ok,
    false,
  );
  assert.equal(
    (await svc.setServiceStatus(2, "Paused", "admin")).errors.status,
    "Please select a status.",
  );
  assert.equal(calls.length, 0);
  fakeBackend({ "PATCH /services/2/status": () => fail(403, "Forbidden.") });
  assert.equal(
    (await svc.setServiceStatus(2, "Active", "admin")).errors.general,
    "Only an administrator can change services.",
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

test("there is no delete support in the service", () => {
  assert.equal(svc.deleteService, undefined);
  assert.equal(svc.checkServiceDeletion, undefined);
});

test("the real service-catalog service uses the real API repositories and no mock module", async () => {
  await assertNoMockImports(["business/services/serviceApiService.js"]);
  await assertImports("business/services/serviceApiService.js", [
    "serviceApiRepository.js",
    "appointmentApiRepository.js",
  ]);
});
