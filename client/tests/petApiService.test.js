// Tests the Batch 2C-2 business layer (petApiService) against a FAKE backend. No real server, database or browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/data/api/apiClient.js";
import { clearToken, saveToken } from "../src/data/storage/tokenStorage.js";
import { toISODate } from "../src/business/utils/format.js";
import * as svc from "../src/business/services/petApiService.js";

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

// routes: { "GET /pets": (options) => response, ... }. A call with no route fails the test.
// The key uses the full path with the query string, for example "GET /appointments?petId=7".
function fakeBackend(routes) {
  calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const key = `${options.method} ${url.replace(BASE, "")}`;
    calls.push({
      key,
      headers: options.headers,
      body: options.body ? JSON.parse(options.body) : undefined,
    });
    if (!routes[key]) throw new Error(`unexpected request: ${key}`);
    return routes[key](options);
  };
}
const keys = () => calls.map((c) => c.key).sort();

const cust = (id, firstName, lastName, contactNumber = "0917 000 0000") => ({
  id,
  firstName,
  lastName,
  contactNumber,
  email: "",
  address: "",
  dateRegistered: "2026-01-05",
});
const pet = (id, customerId, name, extra = {}) => ({
  id,
  customerId,
  name,
  species: "Dog",
  breed: "Shih Tzu",
  birthDate: "2024-03-15",
  sex: "Female",
  notes: "",
  ...extra,
});
const appt = (id, date, time, extra = {}) => ({
  id,
  petId: 7,
  customerId: 4,
  serviceId: 1,
  service: "Full Groom",
  price: 650,
  durationMinutes: 60,
  date,
  time,
  notes: "",
  status: "Completed",
  ...extra,
});
const goodForm = (extra = {}) => ({
  customerId: "4",
  name: "  Mochi  ",
  species: "Dog",
  breed: "  Shih Tzu ",
  birthDate: "2024-03-15",
  sex: "Female",
  notes: "  Friendly  ",
  ...extra,
});

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

const ADMIN = { role: "admin", customerId: null };
const STAFF = { role: "staff", customerId: null };
const CUSTOMER = { role: "customer", customerId: 4 };

// ---- getPetList ------------------------------------------------------------------------------------------------

test("admin: reads pets and customers, adds ownerName and ownerContact, and sorts A-Z by pet name", async () => {
  fakeBackend({
    "GET /pets": () =>
      ok([pet(2, 5, "mochi"), pet(1, 4, "Bella"), pet(3, 4, "Coco")]),
    "GET /customers": () =>
      ok([
        cust(4, "Maria", "Santos", "0917 111 1111"),
        cust(5, "Juan", "Cruz", "0918 222 2222"),
      ]),
  });
  const list = await svc.getPetList(ADMIN);
  assert.deepEqual(keys(), ["GET /customers", "GET /pets"]);
  assert.deepEqual(
    list.map((p) => p.name),
    ["Bella", "Coco", "mochi"],
  );
  assert.equal(list[0].ownerName, "Maria Santos");
  assert.equal(list[0].ownerContact, "0917 111 1111");
  assert.equal(list[2].ownerName, "Juan Cruz");
  assert.equal(list[2].ownerContact, "0918 222 2222");
  assert.equal(list[0].breed, "Shih Tzu"); // the backend fields are kept as they are
  assert.equal(list[0].id, 1);
});

test("staff gets the same list as admin (pets and customers are both requested)", async () => {
  fakeBackend({
    "GET /pets": () => ok([pet(1, 4, "Bella")]),
    "GET /customers": () => ok([cust(4, "Maria", "Santos")]),
  });
  const list = await svc.getPetList(STAFF);
  assert.deepEqual(keys(), ["GET /customers", "GET /pets"]);
  assert.equal(list[0].ownerName, "Maria Santos");
});

test("equal pet names are ordered by id, so the order is always the same", async () => {
  fakeBackend({
    "GET /pets": () => ok([pet(9, 4, "Coco"), pet(3, 4, "Coco")]),
    "GET /customers": () => ok([cust(4, "Maria", "Santos")]),
  });
  assert.deepEqual(
    (await svc.getPetList(ADMIN)).map((p) => p.id),
    [3, 9],
  );
});

test("a pet whose owner is not in the customers list shows 'Unknown owner' and no contact", async () => {
  fakeBackend({
    "GET /pets": () => ok([pet(1, 99, "Bella")]),
    "GET /customers": () => ok([cust(4, "Maria", "Santos")]),
  });
  const [row] = await svc.getPetList(ADMIN);
  assert.equal(row.ownerName, "Unknown owner");
  assert.equal(row.ownerContact, "");
});

test("no pets at all gives an empty list", async () => {
  fakeBackend({ "GET /pets": () => ok([]), "GET /customers": () => ok([]) });
  assert.deepEqual(await svc.getPetList(ADMIN), []);
});

test("customer: NEVER requests GET /customers; reads pets and only their own customer record", async () => {
  fakeBackend({
    "GET /pets": () => ok([pet(2, 4, "Mochi"), pet(1, 4, "Bella")]),
    "GET /customers/4": () => ok(cust(4, "Maria", "Santos", "0917 111 1111")),
  });
  const list = await svc.getPetList(CUSTOMER);
  assert.deepEqual(keys(), ["GET /customers/4", "GET /pets"]);
  assert.ok(!calls.some((c) => c.key === "GET /customers"));
  assert.deepEqual(
    list.map((p) => p.name),
    ["Bella", "Mochi"],
  );
  assert.ok(
    list.every(
      (p) =>
        p.ownerName === "Maria Santos" && p.ownerContact === "0917 111 1111",
    ),
  );
});

test("customer with an id given as text still reads only their own record", async () => {
  fakeBackend({
    "GET /pets": () => ok([]),
    "GET /customers/4": () => ok(cust(4, "Maria", "Santos")),
  });
  await svc.getPetList({ role: "customer", customerId: "4" });
  assert.deepEqual(keys(), ["GET /customers/4", "GET /pets"]);
});

test("a customer without a linked profile gets an empty list and NO request is sent", async () => {
  fakeBackend({});
  for (const customerId of [null, undefined, "", 0, -3, "abc"]) {
    assert.deepEqual(
      await svc.getPetList({ role: "customer", customerId }),
      [],
      String(customerId),
    );
  }
  assert.equal(calls.length, 0);
});

test("a missing viewer or an unknown role is treated like a customer: never GET /customers", async () => {
  fakeBackend({
    "GET /pets": () => ok([]),
    "GET /customers/4": () => ok(cust(4, "Maria", "Santos")),
  });
  await svc.getPetList({ role: "root", customerId: 4 });
  assert.ok(!calls.some((c) => c.key === "GET /customers"));
  assert.deepEqual(await svc.getPetList(undefined), []);
  assert.deepEqual(await svc.getPetList(null), []);
});

test("list: a failing pets request or customers request is thrown to the page, not hidden", async () => {
  fakeBackend({
    "GET /pets": () => fail(500, "Server error."),
    "GET /customers": () => ok([]),
  });
  await assert.rejects(
    svc.getPetList(ADMIN),
    (e) => e instanceof ApiError && e.status === 500,
  );
  fakeBackend({
    "GET /pets": () => ok([]),
    "GET /customers": () => fail(403, "You do not have permission to do this."),
  });
  await assert.rejects(
    svc.getPetList(ADMIN),
    (e) => e instanceof ApiError && e.status === 403,
  );
  fakeBackend({
    "GET /pets": () => ok([]),
    "GET /customers/4": () =>
      fail(403, "You do not have permission to do this."),
  });
  await assert.rejects(
    svc.getPetList(CUSTOMER),
    (e) => e instanceof ApiError && e.status === 403,
  );
});

test("list: when the server cannot be reached the error (status 0) is thrown", async () => {
  fakeBackend({});
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    svc.getPetList(ADMIN),
    (e) => e instanceof ApiError && e.status === 0,
  );
});

// ---- getOwnerOptions -------------------------------------------------------------------------------------------

test("owner options for admin and staff: every customer, A-Z by full name, only id, fullName and contactNumber", async () => {
  fakeBackend({
    "GET /customers": () =>
      ok([cust(4, "Maria", "Santos", "0917"), cust(5, "Ana", "Reyes", "0918")]),
  });
  for (const viewer of [ADMIN, STAFF]) {
    const options = await svc.getOwnerOptions(viewer);
    assert.deepEqual(options, [
      { id: 5, fullName: "Ana Reyes", contactNumber: "0918" },
      { id: 4, fullName: "Maria Santos", contactNumber: "0917" },
    ]);
  }
});

test("owner options for a customer: only themselves, and GET /customers is never requested", async () => {
  fakeBackend({
    "GET /customers/4": () => ok(cust(4, "Maria", "Santos", "0917")),
  });
  assert.deepEqual(await svc.getOwnerOptions(CUSTOMER), [
    { id: 4, fullName: "Maria Santos", contactNumber: "0917" },
  ]);
  assert.deepEqual(keys(), ["GET /customers/4"]);
});

test("owner options for a customer without a profile (or an unknown role without one): empty, no request", async () => {
  fakeBackend({});
  assert.deepEqual(
    await svc.getOwnerOptions({ role: "customer", customerId: null }),
    [],
  );
  assert.deepEqual(await svc.getOwnerOptions(undefined), []);
  assert.equal(calls.length, 0);
});

test("owner options: a failing request is thrown", async () => {
  fakeBackend({ "GET /customers": () => fail(500, "Server error.") });
  await assert.rejects(
    svc.getOwnerOptions(ADMIN),
    (e) => e instanceof ApiError && e.status === 500,
  );
});

// ---- getPetHistory ---------------------------------------------------------------------------------------------

test("history: reads GET /appointments?petId=7 and sorts newest first (date, then time)", async () => {
  fakeBackend({
    "GET /appointments?petId=7": () =>
      ok([
        appt(1, "2026-10-01", "09:00"),
        appt(2, "2026-11-05", "08:00"),
        appt(3, "2026-11-05", "14:30"),
        appt(4, "2026-09-12", "10:00"),
      ]),
  });
  const history = await svc.getPetHistory(7);
  assert.deepEqual(keys(), ["GET /appointments?petId=7"]);
  assert.deepEqual(
    history.map((a) => a.id),
    [3, 2, 1, 4],
  );
  assert.equal(history[0].service, "Full Groom"); // the service name comes from the backend
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
});

test("history: a pet id given as text works, no appointments gives an empty list", async () => {
  fakeBackend({ "GET /appointments?petId=7": () => ok([]) });
  assert.deepEqual(await svc.getPetHistory("7"), []);
});

test("history: an invalid pet id gives an empty list and no request", async () => {
  fakeBackend({});
  for (const bad of [null, undefined, "", "abc", 0, -1, 1.5])
    assert.deepEqual(await svc.getPetHistory(bad), [], String(bad));
  assert.equal(calls.length, 0);
});

test("history: errors (for example 403 or a down server) are thrown to the page", async () => {
  fakeBackend({
    "GET /appointments?petId=7": () =>
      fail(403, "You do not have permission to do this."),
  });
  await assert.rejects(
    svc.getPetHistory(7),
    (e) => e instanceof ApiError && e.status === 403,
  );
});

test("history: does not change the list it was given", async () => {
  const original = [
    appt(1, "2026-10-01", "09:00"),
    appt(2, "2026-11-05", "08:00"),
  ];
  fakeBackend({ "GET /appointments?petId=7": () => ok(original) });
  await svc.getPetHistory(7);
  assert.deepEqual(
    original.map((a) => a.id),
    [1, 2],
  );
});

// ---- getPetSummary ---------------------------------------------------------------------------------------------

test("summary counts total, dogs, cats and other from the list", () => {
  const pets = [
    pet(1, 4, "A"),
    pet(2, 4, "B", { species: "Cat" }),
    pet(3, 4, "C", { species: "Cat" }),
    pet(4, 4, "D", { species: "Other" }),
    pet(5, 4, "E"),
    pet(6, 4, "F"),
  ];
  assert.deepEqual(svc.getPetSummary(pets), {
    total: 6,
    dogs: 3,
    cats: 2,
    other: 1,
  });
  assert.deepEqual(svc.getPetSummary([]), {
    total: 0,
    dogs: 0,
    cats: 0,
    other: 0,
  });
});

// ---- filterPets ------------------------------------------------------------------------------------------------

const rows = [
  { ...pet(7, 4, "Mochi"), ownerName: "Maria Santos" },
  {
    ...pet(17, 5, "Bella", { species: "Cat", breed: "Persian" }),
    ownerName: "Juan Cruz",
  },
  {
    ...pet(27, 4, "Coco", { species: "Other", breed: "Rabbit" }),
    ownerName: "Maria Santos",
  },
  { ...pet(3, 6, "Rex", { breed: "Labrador" }), ownerName: "Ana Reyes" },
];
const ids = (list) => list.map((p) => p.id);

test("filter: empty search and empty species give every pet", () => {
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "", species: "" })),
    [7, 17, 27, 3],
  );
  assert.deepEqual(ids(svc.filterPets(rows, {})), [7, 17, 27, 3]); // missing values are fine
});

test("filter: search by pet name, owner name and breed, ignoring case and spaces around the text", () => {
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "  MOCHI ", species: "" })),
    [7],
  );
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "maria", species: "" })),
    [7, 27],
  );
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "labra", species: "" })),
    [3],
  );
});

test("filter: search by NUMERIC pet id (ids are numbers, so this must not crash)", () => {
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "7", species: "" })),
    [7, 17, 27],
  );
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "17", species: "" })),
    [17],
  );
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "3", species: "" })),
    [3],
  );
});

test("filter: species filter, alone and together with a search", () => {
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "", species: "Cat" })),
    [17],
  );
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "maria", species: "Other" })),
    [27],
  );
  assert.deepEqual(
    ids(svc.filterPets(rows, { search: "maria", species: "Cat" })),
    [],
  );
});

test("filter: no match gives an empty list", () => {
  assert.deepEqual(svc.filterPets(rows, { search: "zzz", species: "" }), []);
});

// ---- createPet -------------------------------------------------------------------------------------------------

test("create OK: sends POST /pets with trimmed values and a NUMERIC customerId, returns { ok, pet }", async () => {
  fakeBackend({
    "POST /pets": () => ok(pet(8, 4, "Mochi", { notes: "Friendly" }), 201),
  });
  const result = await svc.createPet(goodForm());
  assert.equal(result.ok, true);
  assert.equal(result.pet.id, 8);
  assert.deepEqual(keys(), ["POST /pets"]);
  assert.deepEqual(calls[0].body, {
    customerId: 4,
    name: "Mochi",
    species: "Dog",
    breed: "Shih Tzu",
    birthDate: "2024-03-15",
    sex: "Female",
    notes: "Friendly",
  });
  assert.equal(typeof calls[0].body.customerId, "number");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
});

test("create: an empty date of birth and empty notes are sent as empty text; a number owner id works too", async () => {
  fakeBackend({ "POST /pets": () => ok(pet(8, 4, "Mochi"), 201) });
  await svc.createPet(
    goodForm({ birthDate: "", notes: undefined, customerId: 4 }),
  );
  assert.equal(calls[0].body.birthDate, "");
  assert.equal(calls[0].body.notes, "");
  assert.equal(calls[0].body.customerId, 4);
});

test("create: invalid forms are refused with field errors and NO request is sent", async () => {
  fakeBackend({});
  const cases = [
    [{ name: "   " }, "name"],
    [{ name: "x".repeat(51) }, "name"],
    [{ customerId: "" }, "customerId"],
    [{ customerId: "abc" }, "customerId"],
    [{ customerId: "0" }, "customerId"],
    [{ customerId: "1.5" }, "customerId"],
    [{ species: "" }, "species"],
    [{ species: "Dragon" }, "species"],
    [{ breed: "  " }, "breed"],
    [{ breed: "b".repeat(51) }, "breed"],
    [{ birthDate: "2999-01-01" }, "birthDate"],
    [{ sex: "" }, "sex"],
    [{ sex: "Unknown" }, "sex"],
    [{ notes: "n".repeat(301) }, "notes"],
  ];
  for (const [extra, field] of cases) {
    const result = await svc.createPet(goodForm(extra));
    assert.equal(result.ok, false, JSON.stringify(extra));
    assert.ok(result.errors[field], `${field} for ${JSON.stringify(extra)}`);
  }
  assert.equal(calls.length, 0);
});

test("create: a date of birth of today is allowed", async () => {
  fakeBackend({ "POST /pets": () => ok(pet(8, 4, "Mochi"), 201) });
  assert.equal(
    (await svc.createPet(goodForm({ birthDate: toISODate() }))).ok,
    true,
  );
});

test("create: all the field errors are reported together", async () => {
  fakeBackend({});
  const result = await svc.createPet({
    customerId: "",
    name: "",
    species: "",
    breed: "",
    birthDate: "",
    sex: "",
    notes: "",
  });
  assert.deepEqual(Object.keys(result.errors).sort(), [
    "breed",
    "customerId",
    "name",
    "sex",
    "species",
  ]);
  assert.equal(calls.length, 0);
});

test("create: a backend 400 is mapped onto the form fields (unknown fields go to errors.general)", async () => {
  fakeBackend({
    "POST /pets": () =>
      fail(400, "Validation failed. Please check the fields.", {
        name: "Pet name is required.",
        species: "Species must be one of: Dog, Cat, Other.",
      }),
  });
  assert.deepEqual(await svc.createPet(goodForm()), {
    ok: false,
    errors: {
      name: "Pet name is required.",
      species: "Species must be one of: Dog, Cat, Other.",
    },
  });

  fakeBackend({
    "POST /pets": () =>
      fail(400, "Validation failed. Please check the fields.", {
        body: "The request body must be a JSON object.",
      }),
  });
  assert.deepEqual(await svc.createPet(goodForm()), {
    ok: false,
    errors: { general: "Validation failed. Please check the fields." },
  });

  fakeBackend({ "POST /pets": () => fail(400, "Bad request.") });
  assert.deepEqual(await svc.createPet(goodForm()), {
    ok: false,
    errors: { general: "Bad request." },
  });
});

test("create: 403, 404 (owner not found), 401 and a down server become a general form message", async () => {
  for (const [status, message] of [
    [403, "You do not have permission to do this."],
    [404, "Customer 4 was not found."],
    [401, "Authentication required. Please log in."],
    [500, "Server error."],
  ]) {
    fakeBackend({ "POST /pets": () => fail(status, message) });
    assert.deepEqual(
      await svc.createPet(goodForm()),
      { ok: false, errors: { general: message } },
      String(status),
    );
  }
  fakeBackend({});
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const down = await svc.createPet(goodForm());
  assert.equal(down.ok, false);
  assert.ok(down.errors.general.length > 0);
});

test("create: an unexpected (non-API) error is thrown again, not hidden", async () => {
  // The answer's "data" breaks while it is read: that is a programming error, not a backend answer.
  fakeBackend({
    "POST /pets": () =>
      jsonResponse(201, {
        status: "ok",
        get data() {
          throw new RangeError("boom");
        },
      }),
  });
  await assert.rejects(
    svc.createPet(goodForm()),
    (e) => e instanceof RangeError && !(e instanceof ApiError),
  );
});

// ---- updatePet -------------------------------------------------------------------------------------------------

test("update OK: sends PUT /pets/7 with trimmed values and a numeric customerId, returns { ok, pet }", async () => {
  fakeBackend({ "PUT /pets/7": () => ok(pet(7, 4, "Mochi")) });
  const result = await svc.updatePet(7, goodForm());
  assert.equal(result.ok, true);
  assert.equal(result.pet.id, 7);
  assert.deepEqual(keys(), ["PUT /pets/7"]);
  assert.deepEqual(calls[0].body, {
    customerId: 4,
    name: "Mochi",
    species: "Dog",
    breed: "Shih Tzu",
    birthDate: "2024-03-15",
    sex: "Female",
    notes: "Friendly",
  });
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
});

test("update: a pet id given as text is sent as a number in the URL", async () => {
  fakeBackend({ "PUT /pets/7": () => ok(pet(7, 4, "Mochi")) });
  assert.equal((await svc.updatePet("7", goodForm())).ok, true);
});

test("update: changing the owner sends the new owner and NOTHING else (no appointment is moved by the app)", async () => {
  fakeBackend({ "PUT /pets/7": () => ok(pet(7, 5, "Mochi")) });
  const result = await svc.updatePet(7, goodForm({ customerId: "5" }));
  assert.equal(result.ok, true);
  assert.equal(calls[0].body.customerId, 5);
  assert.deepEqual(keys(), ["PUT /pets/7"]); // no appointment request at all
});

test("update: a missing or invalid pet id is refused with 'Pet not found.' and no request", async () => {
  fakeBackend({});
  for (const bad of [null, undefined, "", "abc", 0, -1, 1.5]) {
    assert.deepEqual(
      await svc.updatePet(bad, goodForm()),
      { ok: false, errors: { general: "Pet not found." } },
      String(bad),
    );
  }
  assert.equal(calls.length, 0);
});

test("update: an invalid form is refused with field errors and no request", async () => {
  fakeBackend({});
  const result = await svc.updatePet(
    7,
    goodForm({ name: "", breed: "", customerId: "abc" }),
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.name && result.errors.breed && result.errors.customerId,
  );
  assert.equal(calls.length, 0);
});

test("update: a backend 400 is mapped onto the form fields", async () => {
  fakeBackend({
    "PUT /pets/7": () =>
      fail(400, "Validation failed. Please check the fields.", {
        birthDate: "Date of birth cannot be in the future.",
      }),
  });
  assert.deepEqual(await svc.updatePet(7, goodForm()), {
    ok: false,
    errors: { birthDate: "Date of birth cannot be in the future." },
  });
});

test("update: 403 (not your pet, or giving it away), 404 (pet not found) and a down server become a general message", async () => {
  for (const [status, message] of [
    [403, "You do not have permission to do this."],
    [404, "Pet 7 was not found."],
  ]) {
    fakeBackend({ "PUT /pets/7": () => fail(status, message) });
    assert.deepEqual(
      await svc.updatePet(7, goodForm()),
      { ok: false, errors: { general: message } },
      String(status),
    );
  }
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const down = await svc.updatePet(7, goodForm());
  assert.equal(down.ok, false);
  assert.ok(down.errors.general.length > 0);
});

test("update: an unexpected (non-API) error is thrown again, not hidden", async () => {
  fakeBackend({
    "PUT /pets/7": () =>
      jsonResponse(200, {
        status: "ok",
        get data() {
          throw new RangeError("boom");
        },
      }),
  });
  await assert.rejects(
    svc.updatePet(7, goodForm()),
    (e) => e instanceof RangeError && !(e instanceof ApiError),
  );
});

// ---- scope -----------------------------------------------------------------------------------------------------

test("the service has exactly the agreed functions and no delete", () => {
  assert.deepEqual(Object.keys(svc).sort(), [
    "createPet",
    "filterPets",
    "getOwnerOptions",
    "getPetHistory",
    "getPetList",
    "getPetSummary",
    "updatePet",
  ]);
  assert.equal(svc.deletePet, undefined);
  assert.equal(svc.checkPetDeletion, undefined);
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

test("the real pet service uses the real API repositories and no mock module", async () => {
  await assertNoMockImports(["business/services/petApiService.js"]);
  await assertImports("business/services/petApiService.js", [
    "petApiRepository.js",
    "customerApiRepository.js",
    "appointmentApiRepository.js",
  ]);
});
