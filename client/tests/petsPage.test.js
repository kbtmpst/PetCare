// Tests for the Pets page (Batch 2C-3 admin and staff, Batch 2C-4 customers and owner locking).
// IMPORTANT: these tests do NOT render React and do NOT click anything (there is no browser or React test setup).
//  - the source-level tests only READ the text of the page and its components;
//  - the logic tests cut the REAL functions (loadPets, refreshAfterChange, retryRefresh, handleSave, ...) out of
//    Pets.jsx and run them with fake state setters and a fake backend, so the page's real logic is executed.
// That the page, banner and history are drawn correctly must still be checked by hand in the browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clearToken, saveToken } from "../src/data/storage/tokenStorage.js";
import * as petApiService from "../src/business/services/petApiService.js";

// CRLF (Windows) line endings are turned into LF so the checks behave the same everywhere.
const read = (path) =>
  readFileSync(
    new URL(`../src/presentation/${path}`, import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
// A copy with every run of whitespace turned into ONE space, for assertions about text that JSX may wrap over lines.
const flat = (text) => text.replace(/\s+/g, " ");

const page = read("pages/Pets.jsx");
const table = read("components/pets/PetTable.jsx");
const details = read("components/pets/PetDetailsModal.jsx");
const form = read("components/pets/PetFormModal.jsx");
const pageFlat = flat(page);
const detailsFlat = flat(details);
const petFiles = {
  "Pets.jsx": page,
  "PetTable.jsx": table,
  "PetDetailsModal.jsx": details,
  "PetFormModal.jsx": form,
};

// ---- source-level guards -------------------------------------------------------------------------------------

test("the page and the details window use the API-backed business service, not the mock one", () => {
  assert.match(page, /business\/services\/petApiService\.js/);
  assert.match(details, /business\/services\/petApiService\.js/);
  for (const [name, source] of Object.entries(petFiles)) {
    assert.doesNotMatch(source, /business\/services\/petService\.js/, name);
    assert.doesNotMatch(source, /data\/repositories\//, name); // the presentation layer never talks to the data layer
  }
});

test("no delete UI or delete logic is left in the Pets page or its components", () => {
  for (const [name, source] of Object.entries(petFiles)) {
    assert.doesNotMatch(
      source,
      /Trash2|onDelete|deletePet|checkPetDeletion|deleteTarget|blockedMessage|MessageDialog|ConfirmDialog|danger-outline|askToDelete/,
      name,
    );
    assert.doesNotMatch(source, /Delete/, name);
  }
});

test("the old owner-change appointment notice is gone (appointments stay with their original owner)", () => {
  assert.doesNotMatch(page, /open appointments|now belong/i);
  assert.doesNotMatch(page, /editingPet\.customerId|form\.customerId/); // the page no longer compares owners
});

test("the page still offers Add, View and Edit", () => {
  assert.match(page, /Add Pet/);
  assert.match(page, /onClick=\{openNewForm\}/);
  assert.match(pageFlat, /onView=\{\(pet\) => setSelectedId\(pet\.id\)\}/);
  assert.match(page, /onEdit=\{openEditForm\}/);
  assert.match(table, /View \$\{pet\.id\}/);
  assert.match(table, /Edit \$\{pet\.id\}/);
  assert.match(details, /onEdit\(pet\)/);
});

test("create and update go through the API service, and the list is reloaded after both", () => {
  assert.match(page, /updatePet\(editingPet\.id, formToSave\)/);
  assert.match(page, /createPet\(formToSave\)/);
  assert.match(page, /setPets\(await getPetList\(viewer\)\)/);
  assert.match(page, /await refreshAfterChange\(/);
});

test("the page loads pets and owners for the logged-in viewer (role and customerId from useAuth)", () => {
  assert.match(pageFlat, /const \{ user \} = useAuth\(\)/);
  assert.match(
    pageFlat,
    /const viewer = \{ role: user\.role, customerId: user\.customerId \}/,
  );
  assert.match(
    pageFlat,
    /Promise\.all\(\s*\[\s*getPetList\(viewer\)\s*,\s*getOwnerOptions\(viewer\)\s*,?\s*\]\s*,?\s*\)/,
  ); // a formatter may add trailing commas
});

test("the page only uses the role to lock the owner for customers; it adds no other permission rules (the backend decides)", () => {
  assert.doesNotMatch(page, /canManage|canAccess|canEdit/);
  assert.match(
    pageFlat,
    /const isStaff = user\.role === "admin" \|\| user\.role === "staff"/,
  );
  assert.match(pageFlat, /const isCustomer = !isStaff/);
});

test("search, species filter, summary cards and the filters component are still connected", () => {
  assert.match(page, /filterPets\(pets, filters\)/);
  assert.match(page, /getPetSummary\(pets\)/);
  assert.match(page, /<PetFilters/);
  assert.match(page, /speciesOptions=\{PET_SPECIES\}/);
  for (const label of ["Total Pets", "Dogs", "Cats", "Other Animals"])
    assert.match(page, new RegExp(`label="${label}"`));
  assert.match(
    page,
    /Showing \{visiblePets\.length\} of \{pets\.length\} pets/,
  );
});

test("loading, error with retry, empty and no-match states, and the save-failure message are present", () => {
  assert.match(page, /Loading pets/);
  assert.match(page, /Try again/);
  assert.match(page, /onClick=\{loadPets\}/);
  assert.match(page, /No pets yet/);
  assert.match(page, /No pets match your search or filters/);
  assert.match(page, /SAVE_FAILED_MESSAGE/);
  assert.match(form, /Saving\.\.\./); // the form keeps its own saving state
  // The loading screen comes before the error screen, so "Try again" can show the loading text again.
  assert.ok(page.indexOf("if (loading)") < page.indexOf("if (loadError)"));
});

test("the 'saved but refresh failed' Retry banner is in the page and wired to retryRefresh", () => {
  assert.match(page, /\{refreshProblem && \(/);
  assert.match(page, /onClick=\{retryRefresh\}/);
  assert.match(page, /disabled=\{retryingRefresh\}/);
  assert.match(page, /\{retryingRefresh \? "Retrying\.\.\." : "Retry"\}/);
  assert.match(
    pageFlat,
    /The change was saved successfully, but the pet list could not be refreshed/,
  );
  assert.match(page, /refreshProblem\.retryFailed/);
});

test("the grooming history uses the API service and has loading, error with retry and empty states", () => {
  assert.match(details, /getPetHistory\(pet\.id\)/);
  assert.match(details, /Loading history/);
  assert.match(detailsFlat, /No appointments yet for/);
  assert.match(details, /historyError/);
  assert.match(details, /onClick=\{loadHistory\}/);
  assert.match(details, /Try again/);
  assert.match(details, /\.catch\(/); // a failed history request can no longer crash the window
});

test("the pet form takes an optional lockOwner (default false), preselects the only owner, and disables the dropdown", () => {
  const formFlat = flat(form);
  assert.doesNotMatch(form, /petApiService/); // the form still never talks to the business layer
  assert.match(
    formFlat,
    /export default function PetFormModal\(\s*\{\s*pet,\s*owners,\s*lockOwner = false,\s*onSave,\s*onClose,?\s*\}\s*\)/,
  ); // a formatter may wrap the parameters and add a trailing comma
  assert.match(
    formFlat,
    /useState\(\s*\(\)\s*=>\s*toFormValues\(\s*pet\s*,\s*(?:\(\s*)?lockOwner && owners\.length === 1 \? owners\[0\] : null(?:\s*\))?\s*,?\s*\)\s*,?\s*\)/,
  ); // a formatter may wrap the call over several lines
  assert.match(
    formFlat,
    /if \(!pet\) return onlyOwner \? \{ \.\.\.EMPTY_FORM, customerId: onlyOwner\.id \} : EMPTY_FORM;/,
  );
  assert.match(formFlat, /disabled=\{lockOwner\}/);
  assert.match(formFlat, /Pets are registered under your account\./);
  // The owner dropdown is the ONLY control that lockOwner disables.
  assert.equal((form.match(/disabled=\{lockOwner\}/g) || []).length, 1);
});

test("the page locks the owner for customers only, and forces their own customerId when saving", () => {
  assert.match(pageFlat, /lockOwner=\{isCustomer\}/);
  assert.match(
    pageFlat,
    /const formToSave = isCustomer \? \{ \.\.\.form, customerId: user\.customerId \} : form;/,
  );
});

test("a customer without a linked profile cannot add pets and sees an explanation (admin and staff always can)", () => {
  assert.match(pageFlat, /\{\(!isCustomer \|\| hasCustomerProfile\) && \(/);
  assert.match(
    pageFlat,
    /const hasCustomerProfile = Number\.isInteger\(user\.customerId\)/,
  );
  assert.match(page, /No customer profile is linked to this account yet\./);
});

test("customers get their own wording; admin and staff keep the original wording", () => {
  assert.match(
    pageFlat,
    /subtitle=\{\s*isCustomer\s*\?\s*"Your registered pets\."\s*:\s*"Manage registered pets and their owners\."\s*\}/,
  ); // a formatter may wrap the ternary
  // Each message is tied to its own condition (no profile / customer / admin and staff).
  assert.match(
    pageFlat,
    /if \(isCustomer && !hasCustomerProfile\) emptyMessage = "No customer profile is linked to this account yet\."/,
  );
  assert.match(
    pageFlat,
    /else if \(isCustomer\) emptyMessage = "No pets yet\. Click “Add Pet” to register your first one\."/,
  );
  assert.match(
    pageFlat,
    /else emptyMessage = "No pets yet\. Click “Add Pet” to register the first one\."/,
  );
});

test("the table and details components are unchanged by customer access (no role logic, no delete)", () => {
  for (const source of [table, details])
    assert.doesNotMatch(
      source,
      /useAuth|user\.role|isCustomer|isStaff|lockOwner|customerId ===/,
    );
});

test("the pet table and details components are used only by the Pets page", () => {
  const found = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (
        /\.jsx?$/.test(entry) &&
        /PetTable|PetDetailsModal/.test(readFileSync(full, "utf8"))
      )
        found.push(entry);
    }
  })(fileURLToPath(new URL("../src", import.meta.url)));
  assert.deepEqual(found.sort(), [
    "PetDetailsModal.jsx",
    "PetTable.jsx",
    "Pets.jsx",
  ]);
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

test("the Pets page, its components and its service use the real API code and no mock module", async () => {
  await assertNoMockImports([
    "presentation/pages/Pets.jsx",
    "presentation/components/pets/PetDetailsModal.jsx",
    "presentation/components/pets/PetFilters.jsx",
    "presentation/components/pets/PetFormModal.jsx",
    "presentation/components/pets/PetTable.jsx",
    "business/services/petApiService.js",
  ]);
  await assertImports("presentation/pages/Pets.jsx", ["petApiService.js"]);
});

// ---- real page logic (fake state, fake backend) --------------------------------------------------------------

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

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

const cust = (id, firstName, lastName) => ({
  id,
  firstName,
  lastName,
  contactNumber: "0917 000 0000",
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
  birthDate: "",
  sex: "Female",
  notes: "",
  ...extra,
});
const goodForm = (extra = {}) => ({
  customerId: "4",
  name: "Mochi",
  species: "Dog",
  breed: "Shih Tzu",
  birthDate: "",
  sex: "Female",
  notes: "",
  ...extra,
});
const ADMIN = { role: "admin", customerId: null };
const STAFF = { role: "staff", customerId: null };
const CUSTOMER = { role: "customer", customerId: 4 };

// Cuts one top-level function of the component out of Pets.jsx (it ends at the first "\n  }\n").
function functionSource(name) {
  const match = page.match(
    new RegExp(
      `  (?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`,
    ),
  );
  assert.ok(match, `${name} was not found in Pets.jsx`);
  return match[0];
}

// Builds the page's real functions around fake state. "log" records what each setter was called with, in order.
function buildPage({
  viewer = ADMIN,
  editingPet = null,
  refreshProblem = null,
  retryingRefresh = false,
} = {}) {
  const log = {
    pets: [],
    owners: [],
    loading: [],
    loadError: [],
    notice: [],
    problem: [],
    retrying: [],
    showForm: [],
    editing: [],
  };
  const scope = {
    viewer,
    user: viewer,
    isCustomer: viewer.role !== "admin" && viewer.role !== "staff",
    editingPet,
    refreshProblem,
    retryingRefresh,
    SAVE_FAILED_MESSAGE: "Something went wrong while saving. Please try again.",
    getPetList: petApiService.getPetList,
    getOwnerOptions: petApiService.getOwnerOptions,
    createPet: petApiService.createPet,
    updatePet: petApiService.updatePet,
    setPets: (v) => log.pets.push(v),
    setOwners: (v) => log.owners.push(v),
    setLoading: (v) => log.loading.push(v),
    setLoadError: (v) => log.loadError.push(v),
    setNotice: (v) => log.notice.push(v),
    setRefreshProblem: (v) => log.problem.push(v),
    setRetryingRefresh: (v) => log.retrying.push(v),
    setShowForm: (v) => log.showForm.push(v),
    setEditingPet: (v) => log.editing.push(v),
  };
  const names = [
    "loadPets",
    "refreshAfterChange",
    "retryRefresh",
    "closeForm",
    "handleSave",
  ];
  const body = `${names.map(functionSource).join("\n")}\nreturn { ${names.join(", ")} };`;
  return {
    log,
    ...new Function(...Object.keys(scope), body)(...Object.values(scope)),
  };
}

const LIST_ROUTES = (pets = [pet(1, 4, "Bella")]) => ({
  "GET /pets": () => ok(pets),
  "GET /customers": () => ok([cust(4, "Maria", "Santos")]),
});

// -- loading --

test("load OK: asks for pets and customers (admin), stores both, and ends loading", async () => {
  fakeBackend(LIST_ROUTES());
  const { log, loadPets } = buildPage();
  await loadPets();
  // The list and the owner dropdown each read the customers, so GET /customers is sent twice on load (see the report).
  assert.deepEqual(calls.map((c) => c.key).sort(), [
    "GET /customers",
    "GET /customers",
    "GET /pets",
  ]);
  assert.equal(log.pets[0][0].ownerName, "Maria Santos");
  assert.deepEqual(log.owners[0], [
    { id: 4, fullName: "Maria Santos", contactNumber: "0917 000 0000" },
  ]);
  assert.deepEqual(log.loading, [true, false]);
  assert.deepEqual(log.loadError, [""]);
});

test("load fails with an API error: its message is shown, nothing is stored, loading ends", async () => {
  fakeBackend({
    "GET /pets": () => fail(500, "Server error."),
    "GET /customers": () => ok([]),
  });
  const { log, loadPets } = buildPage();
  await loadPets();
  assert.deepEqual(log.pets, []);
  assert.deepEqual(log.loadError, ["", "Server error."]);
  assert.deepEqual(log.loading, [true, false]);
});

test("load fails because the server cannot be reached: a user-friendly message is shown", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const { log, loadPets } = buildPage();
  await loadPets();
  assert.equal(log.loadError.length, 2);
  assert.ok(log.loadError[1].length > 0);
  assert.deepEqual(log.loading, [true, false]);
});

test("'Try again' (calling loadPets again after a failure) loads the list and clears the error", async () => {
  fakeBackend({
    "GET /pets": () => fail(500, "Server error."),
    "GET /customers": () => ok([]),
  });
  const { log, loadPets } = buildPage();
  await loadPets();
  fakeBackend(LIST_ROUTES());
  await loadPets();
  assert.equal(log.pets.length, 1);
  assert.deepEqual(log.loadError, ["", "Server error.", ""]);
  assert.deepEqual(log.loading, [true, false, true, false]);
});

// -- saving --

test("add OK: sends POST /pets, reloads the list, shows 'Pet <id> added.' and closes the form", async () => {
  fakeBackend({
    ...LIST_ROUTES([pet(1, 4, "Bella"), pet(8, 4, "Mochi")]),
    "POST /pets": () => ok(pet(8, 4, "Mochi"), 201),
  });
  const { log, handleSave } = buildPage();
  const result = await handleSave(goodForm());
  assert.equal(result.ok, true);
  assert.deepEqual(
    calls.map((c) => c.key),
    ["POST /pets", "GET /pets", "GET /customers"],
  );
  assert.equal(calls[0].body.customerId, 4);
  assert.equal(log.pets[0].length, 2);
  assert.deepEqual(log.notice, [{ type: "success", text: "Pet 8 added." }]);
  assert.deepEqual(log.problem, [null]);
  assert.deepEqual(log.showForm, [false]);
  assert.deepEqual(log.editing, [null]);
});

test("edit OK: sends PUT /pets/<id> for the pet being edited and shows 'Pet <id> updated.'", async () => {
  fakeBackend({
    ...LIST_ROUTES(),
    "PUT /pets/7": () => ok(pet(7, 4, "Mochi")),
  });
  const { log, handleSave } = buildPage({ editingPet: pet(7, 4, "Mochi") });
  const result = await handleSave(goodForm());
  assert.equal(result.ok, true);
  assert.equal(calls[0].key, "PUT /pets/7");
  assert.deepEqual(log.notice, [{ type: "success", text: "Pet 7 updated." }]);
});

test("edit with a NEW owner: only the pet is saved and the notice is the plain one (no appointment-transfer message)", async () => {
  fakeBackend({
    ...LIST_ROUTES(),
    "PUT /pets/7": () => ok(pet(7, 5, "Mochi")),
  });
  const { log, handleSave } = buildPage({ editingPet: pet(7, 4, "Mochi") });
  const result = await handleSave(goodForm({ customerId: "5" }));
  assert.equal(result.ok, true);
  assert.equal(calls[0].body.customerId, 5);
  assert.ok(
    !calls.some((c) => c.key.includes("/appointments")),
    "no appointment request at all",
  );
  assert.deepEqual(log.notice, [{ type: "success", text: "Pet 7 updated." }]);
  assert.doesNotMatch(log.notice[0].text, /appointment|owner/i);
});

test("save with an invalid form: the field errors go back to the form, nothing is reloaded, the form stays open", async () => {
  fakeBackend({});
  const { log, handleSave } = buildPage();
  const result = await handleSave(goodForm({ name: "", breed: "" }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.name && result.errors.breed);
  assert.equal(calls.length, 0);
  assert.deepEqual(log.notice, []);
  assert.deepEqual(log.showForm, []);
});

test("save: a backend 400 is mapped onto the form fields and the form stays open", async () => {
  fakeBackend({
    "POST /pets": () =>
      fail(400, "Validation failed.", {
        species: "Species must be one of: Dog, Cat, Other.",
      }),
  });
  const { log, handleSave } = buildPage();
  const result = await handleSave(goodForm());
  assert.deepEqual(result, {
    ok: false,
    errors: { species: "Species must be one of: Dog, Cat, Other." },
  });
  assert.deepEqual(log.showForm, []);
  assert.deepEqual(log.notice, []);
});

test("save: a 403 or 404 shows its message in the form", async () => {
  fakeBackend({
    "PUT /pets/7": () => fail(403, "You do not have permission to do this."),
  });
  const { handleSave } = buildPage({ editingPet: pet(7, 4, "Mochi") });
  assert.deepEqual(await handleSave(goodForm()), {
    ok: false,
    errors: { general: "You do not have permission to do this." },
  });
  fakeBackend({ "POST /pets": () => fail(404, "Customer 4 was not found.") });
  const second = buildPage();
  assert.deepEqual(await second.handleSave(goodForm()), {
    ok: false,
    errors: { general: "Customer 4 was not found." },
  });
});

test("save: an unexpected (non-API) error becomes the generic save message instead of crashing the page", async () => {
  fakeBackend({
    "POST /pets": () =>
      jsonResponse(201, {
        status: "ok",
        get data() {
          throw new RangeError("boom");
        },
      }),
  });
  const { log, handleSave } = buildPage();
  assert.deepEqual(await handleSave(goodForm()), {
    ok: false,
    errors: { general: "Something went wrong while saving. Please try again." },
  });
  assert.deepEqual(log.notice, []);
});

// -- saved but the list refresh failed, and Retry --

const SAVED = "Pet 8 added.";

test("save OK but the refresh FAILS: the save is acknowledged (no error notice), the form closes, and a retry is offered", async () => {
  fakeBackend({
    "POST /pets": () => ok(pet(8, 4, "Mochi"), 201),
    "GET /pets": () => fail(500, "Server error."),
    "GET /customers": () => ok([]),
  });
  const { log, handleSave } = buildPage();
  const result = await handleSave(goodForm());
  assert.equal(result.ok, true); // never reported as a failed save
  assert.deepEqual(log.pets, []); // the old list is left as it is
  assert.deepEqual(log.problem, [{ savedText: SAVED, retryFailed: false }]);
  assert.deepEqual(log.notice, [null]); // an older notice is cleared and no notice says the save failed
  assert.deepEqual(log.showForm, [false]);
});

test("Retry succeeds: the list is updated, a success notice names the saved pet, and the warning goes away", async () => {
  fakeBackend(LIST_ROUTES([pet(1, 4, "Bella"), pet(8, 4, "Mochi")]));
  const { log, retryRefresh } = buildPage({
    refreshProblem: { savedText: SAVED, retryFailed: false },
  });
  await retryRefresh();
  assert.equal(log.pets[0].length, 2);
  assert.deepEqual(log.notice, [
    { type: "success", text: `${SAVED} The pet list is now up to date.` },
  ]);
  assert.deepEqual(log.problem, [null]);
  assert.deepEqual(log.retrying, [true, false]);
});

test("Retry fails again: the warning stays, says the list still could not be loaded, and Retry works again", async () => {
  const problem = { savedText: SAVED, retryFailed: false };
  fakeBackend({
    "GET /pets": () => fail(500, "Server error."),
    "GET /customers": () => ok([]),
  });
  const first = buildPage({ refreshProblem: problem });
  await first.retryRefresh();
  assert.equal(typeof first.log.problem[0], "function"); // "keep the old problem and add retryFailed"
  assert.deepEqual(first.log.problem[0](problem), {
    savedText: SAVED,
    retryFailed: true,
  });
  assert.deepEqual(first.log.pets, []);
  assert.deepEqual(first.log.notice, []);
  assert.deepEqual(first.log.retrying, [true, false]); // enabled again, so the user can click Retry again

  fakeBackend(LIST_ROUTES());
  const second = buildPage({
    refreshProblem: { ...problem, retryFailed: true },
  });
  await second.retryRefresh();
  assert.deepEqual(second.log.notice, [
    { type: "success", text: `${SAVED} The pet list is now up to date.` },
  ]);
  assert.equal(second.log.problem.at(-1), null);
});

test("a second click while a retry is running does nothing", async () => {
  fakeBackend({});
  const { log, retryRefresh } = buildPage({
    refreshProblem: { savedText: SAVED, retryFailed: false },
    retryingRefresh: true,
  });
  await retryRefresh();
  assert.equal(calls.length, 0);
  assert.deepEqual(log.retrying, []);
});

// -- customers (Batch 2C-4) --

const CUSTOMER_ROUTES = (pets = [pet(1, 4, "Bella")]) => ({
  "GET /pets": () => ok(pets),
  "GET /customers/4": () => ok(cust(4, "Maria", "Santos")),
});

test("customer load: pets and ONLY their own record are requested, GET /customers is never sent", async () => {
  fakeBackend(CUSTOMER_ROUTES());
  const { log, loadPets } = buildPage({ viewer: CUSTOMER });
  await loadPets();
  assert.ok(!calls.some((c) => c.key === "GET /customers"));
  assert.ok(
    calls.some((c) => c.key === "GET /pets") &&
      calls.some((c) => c.key === "GET /customers/4"),
  );
  assert.equal(log.pets[0][0].ownerName, "Maria Santos");
  assert.deepEqual(log.owners[0], [
    { id: 4, fullName: "Maria Santos", contactNumber: "0917 000 0000" },
  ]); // only themselves
  assert.deepEqual(log.loading, [true, false]);
});

test("customer without a linked profile: nothing is requested and the list is empty", async () => {
  fakeBackend({});
  const { log, loadPets } = buildPage({
    viewer: { role: "customer", customerId: null },
  });
  await loadPets();
  assert.equal(calls.length, 0);
  assert.deepEqual(log.pets, [[]]);
  assert.deepEqual(log.owners, [[]]);
  assert.deepEqual(log.loadError, [""]);
});

test("customer add: even a tampered form owner (99) is replaced by the customer's OWN id before sending", async () => {
  fakeBackend({
    ...CUSTOMER_ROUTES(),
    "POST /pets": () => ok(pet(8, 4, "Mochi"), 201),
  });
  const { log, handleSave } = buildPage({ viewer: CUSTOMER });
  const result = await handleSave(goodForm({ customerId: "99" }));
  assert.equal(result.ok, true);
  const post = calls.find((c) => c.key === "POST /pets");
  assert.equal(post.body.customerId, 4);
  assert.deepEqual(log.notice, [{ type: "success", text: "Pet 8 added." }]);
});

test("customer add: an empty owner in the form is also filled with the customer's own id", async () => {
  fakeBackend({
    ...CUSTOMER_ROUTES(),
    "POST /pets": () => ok(pet(8, 4, "Mochi"), 201),
  });
  const { handleSave } = buildPage({ viewer: CUSTOMER });
  assert.equal((await handleSave(goodForm({ customerId: "" }))).ok, true);
  assert.equal(calls.find((c) => c.key === "POST /pets").body.customerId, 4);
});

test("customer edit: sends PUT for the pet being edited and keeps the customer as the owner", async () => {
  fakeBackend({
    ...CUSTOMER_ROUTES(),
    "PUT /pets/7": () => ok(pet(7, 4, "Mochi")),
  });
  const { handleSave } = buildPage({
    viewer: CUSTOMER,
    editingPet: pet(7, 4, "Mochi"),
  });
  assert.equal((await handleSave(goodForm({ customerId: "5" }))).ok, true);
  const put = calls.find((c) => c.key === "PUT /pets/7");
  assert.equal(put.body.customerId, 4);
  assert.ok(!calls.some((c) => c.key === "GET /customers"));
});

test("customer: a backend 403 (for example someone else's pet) is shown in the form and nothing changes", async () => {
  fakeBackend({
    "PUT /pets/9": () => fail(403, "You do not have permission to do this."),
  });
  const { log, handleSave } = buildPage({
    viewer: CUSTOMER,
    editingPet: pet(9, 5, "Rex"),
  });
  assert.deepEqual(await handleSave(goodForm()), {
    ok: false,
    errors: { general: "You do not have permission to do this." },
  });
  assert.deepEqual(log.notice, []);
  assert.deepEqual(log.showForm, []);
});

test("customer: the refresh after a save asks only for their own data, and Retry works the same way", async () => {
  fakeBackend({
    ...CUSTOMER_ROUTES(),
    "POST /pets": () => ok(pet(8, 4, "Mochi"), 201),
  });
  const { handleSave } = buildPage({ viewer: CUSTOMER });
  await handleSave(goodForm());
  assert.deepEqual(calls.map((c) => c.key).sort(), [
    "GET /customers/4",
    "GET /pets",
    "POST /pets",
  ]);

  fakeBackend(CUSTOMER_ROUTES());
  const { log, retryRefresh } = buildPage({
    viewer: CUSTOMER,
    refreshProblem: { savedText: SAVED, retryFailed: false },
  });
  await retryRefresh();
  assert.ok(!calls.some((c) => c.key === "GET /customers"));
  assert.deepEqual(log.notice, [
    { type: "success", text: `${SAVED} The pet list is now up to date.` },
  ]);
});

// -- admin and staff keep unrestricted owner selection (regression protection) --

test("admin and staff add: the owner chosen in the form is sent as chosen (no forcing, no locking)", async () => {
  for (const viewer of [ADMIN, STAFF]) {
    fakeBackend({
      ...LIST_ROUTES(),
      "POST /pets": () => ok(pet(8, 5, "Mochi"), 201),
    });
    const { handleSave } = buildPage({ viewer });
    assert.equal(
      (await handleSave(goodForm({ customerId: "5" }))).ok,
      true,
      viewer.role,
    );
    assert.equal(
      calls.find((c) => c.key === "POST /pets").body.customerId,
      5,
      viewer.role,
    );
  }
});

test("admin and staff edit: they can still give a pet to another owner", async () => {
  for (const viewer of [ADMIN, STAFF]) {
    fakeBackend({
      ...LIST_ROUTES(),
      "PUT /pets/7": () => ok(pet(7, 6, "Mochi")),
    });
    const { handleSave } = buildPage({
      viewer,
      editingPet: pet(7, 4, "Mochi"),
    });
    assert.equal(
      (await handleSave(goodForm({ customerId: "6" }))).ok,
      true,
      viewer.role,
    );
    assert.equal(
      calls.find((c) => c.key === "PUT /pets/7").body.customerId,
      6,
      viewer.role,
    );
  }
});

test("admin and staff add with no owner chosen: still refused by validation, nothing is sent", async () => {
  fakeBackend({});
  const { handleSave } = buildPage({ viewer: ADMIN });
  const result = await handleSave(goodForm({ customerId: "" }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.customerId);
  assert.equal(calls.length, 0);
});
