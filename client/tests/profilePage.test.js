// Tests for the Profile page "My customer details" card (Batch 2B-4).
// IMPORTANT: like customersPage.test.js, these tests do NOT render React and do NOT click anything.
//  - the source-level tests only READ the text of Profile.jsx and CustomerFormModal.jsx;
//  - the logic tests cut the REAL functions loadMyRecord and saveMyDetails out of Profile.jsx and run them with fake
//    state setters and a fake backend.
// That the card is drawn correctly must still be checked by hand in the browser (logged in as a customer).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../src/data/api/apiClient.js";
import { clearToken, saveToken } from "../src/data/storage/tokenStorage.js";
import * as customerApiService from "../src/business/services/customerApiService.js";

// CRLF (Windows) line endings are turned into LF so the checks behave the same everywhere.
const read = (path) =>
  readFileSync(
    new URL(`../src/presentation/${path}`, import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
const profile = read("pages/Profile.jsx");
const modal = read("components/customers/CustomerFormModal.jsx");

// A copy of a source text with every run of spaces, tabs and line breaks turned into ONE space. JSX can be formatted
// over several lines (by hand or by a formatter), so assertions about a sentence or a JSX expression use this copy and
// allow optional whitespace (\s*) inside brackets. The words, order and names being checked stay exact.
const flat = (text) => text.replace(/\s+/g, " ");
const profileFlat = flat(profile);
const modalFlat = flat(modal);

// ---- source-level guards -------------------------------------------------------------------------------------

test("Profile uses the API customer service (not the mock one) and reuses the existing form modal", () => {
  assert.match(profile, /business\/services\/customerApiService\.js/);
  assert.doesNotMatch(profile, /business\/services\/customerService\.js/);
  assert.doesNotMatch(profile, /data\/repositories\//); // the page never talks to the data layer directly
  assert.match(
    profile,
    /import CustomerFormModal from "\.\.\/components\/customers\/CustomerFormModal\.jsx"/,
  );
  assert.match(profile, /title="Edit My Details"/);
});

test("the 'My customer details' card is only for customers", () => {
  assert.match(profile, /const isCustomer = user\.role === "customer"/);
  assert.match(profile, /\{isCustomer && \(/);
  // The card, its edit button and the modal all sit behind the customer check or need a loaded customer record.
  const cardStart = profile.indexOf("{isCustomer && (");
  assert.ok(cardStart > -1);
  assert.ok(profile.indexOf('title="My customer details"') > cardStart);
  assert.ok(profile.indexOf("Edit details") > cardStart);
  assert.match(profile, /\{showEditForm && myRecord && \(/);
  assert.match(
    profileFlat,
    /if \(\s*isCustomer && hasCustomerProfile\s*\) loadMyRecord\(\)/,
  );
});

test("the original Account and Change password cards are still there, and the login email is not edited", () => {
  assert.match(profile, /title="Account"/);
  assert.match(profile, /title="Change password"/);
  assert.match(profile, /authService\.changePassword\(/);
  assert.match(profile, /\{user\.email\}/);
  assert.match(profile, /Contact email/); // the customer-record email has its own label
  assert.match(
    profileFlat,
    /Your login email is shown under Account and is separate/,
  ); // may wrap over lines
  assert.doesNotMatch(profile, /updateUser|setUser|\/auth\/me/);
});

test("no delete, and no change to AuthContext use beyond reading the user", () => {
  assert.doesNotMatch(profile, /Delete|deleteCustomer/);
  assert.match(profileFlat, /const \{\s*user\s*\} = useAuth\(\)/);
});

test("the form modal keeps its default titles and only takes an optional title", () => {
  assert.match(
    modalFlat,
    /title=\{\s*title \?\? \(\s*isEditing \? `Edit Customer \$\{customer\.id\}` : "New Customer"\s*\)\s*\}/,
  );
  assert.match(
    modalFlat,
    /export default function CustomerFormModal\(\s*\{\s*customer,\s*title,\s*onSave,\s*onClose,?\s*\}\s*\)/,
  ); // a formatter may add a trailing comma
});

test("the Customers page does not pass a title, so its modal titles stay the same", () => {
  const customersPage = flat(read("pages/Customers.jsx"));
  assert.match(
    customersPage,
    /<CustomerFormModal\s+customer=\{editingCustomer\}\s+onSave=\{handleSave\}\s+onClose=\{closeForm\}\s*\/>/,
  );
  assert.doesNotMatch(customersPage, /title=\{|title="Edit/);
});

// ---- real function logic (fake state, fake backend) ----------------------------------------------------------

const BASE = "http://localhost:5000/api";
let calls;
const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const ok = (data) => jsonResponse(200, { status: "ok", data });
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

const MARIA = {
  id: 7,
  firstName: "Maria",
  lastName: "Santos",
  contactNumber: "0917 123 4567",
  email: "maria@example.com",
  address: "Cebu",
  dateRegistered: "2026-01-05",
};
const goodForm = (extra = {}) => ({
  firstName: "Maria",
  lastName: "Santos",
  contactNumber: "0917 123 4567",
  email: "new@example.com",
  address: "Cebu City",
  ...extra,
});

// Cuts one top-level function of the component out of Profile.jsx (it ends at the first "\n  }\n").
function functionSource(name) {
  const match = profile.match(
    new RegExp(`  async function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`),
  );
  assert.ok(match, `${name} was not found in Profile.jsx`);
  return match[0];
}

function buildLogic({ customerId = 7 } = {}) {
  const log = {
    record: [],
    loading: [],
    loadError: [],
    notice: [],
    showForm: [],
  };
  const scope = {
    user: { customerId },
    getMyCustomerRecord: customerApiService.getMyCustomerRecord,
    updateCustomer: customerApiService.updateCustomer,
    SAVE_FAILED_MESSAGE: "Something went wrong while saving. Please try again.",
    setMyRecord: (v) => log.record.push(v),
    setMyLoading: (v) => log.loading.push(v),
    setMyLoadError: (v) => log.loadError.push(v),
    setNotice: (v) => log.notice.push(v),
    setShowEditForm: (v) => log.showForm.push(v),
  };
  const build = (name) =>
    new Function(...Object.keys(scope), `return (${functionSource(name)});`)(
      ...Object.values(scope),
    );
  return {
    log,
    loadMyRecord: build("loadMyRecord"),
    saveMyDetails: build("saveMyDetails"),
  };
}

test("load OK: asks only for the customer's own record and stores it", async () => {
  fakeBackend({ "GET /customers/7": () => ok(MARIA) });
  const { log, loadMyRecord } = buildLogic();
  await loadMyRecord();
  assert.deepEqual(
    calls.map((c) => c.key),
    ["GET /customers/7"],
  );
  assert.equal(log.record[0].fullName, "Maria Santos");
  assert.deepEqual(log.loading, [true, false]);
  assert.deepEqual(log.loadError, [""]);
});

test("load fails with an API error: the error message is shown and loading ends", async () => {
  fakeBackend({
    "GET /customers/7": () =>
      fail(403, "You do not have permission to do this."),
  });
  const { log, loadMyRecord } = buildLogic();
  await loadMyRecord();
  assert.deepEqual(log.record, []);
  assert.deepEqual(log.loadError, [
    "",
    "You do not have permission to do this.",
  ]);
  assert.deepEqual(log.loading, [true, false]);
});

test("load fails because the server is unreachable: the 'cannot reach the server' message is shown", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const { log, loadMyRecord } = buildLogic();
  await loadMyRecord();
  assert.equal(log.loadError.length, 2);
  assert.ok(log.loadError[1].length > 0);
  assert.deepEqual(log.loading, [true, false]);
});

test("save OK: sends PUT for the user's OWN customerId, updates the card, shows a success notice, closes the form", async () => {
  fakeBackend({
    "PUT /customers/7": () =>
      ok({ ...MARIA, email: "new@example.com", address: "Cebu City" }),
  });
  const { log, saveMyDetails } = buildLogic();
  const result = await saveMyDetails(goodForm());
  assert.equal(result.ok, true);
  assert.deepEqual(
    calls.map((c) => c.key),
    ["PUT /customers/7"],
  );
  assert.equal(calls[0].body.email, "new@example.com");
  assert.equal(log.record[0].address, "Cebu City");
  assert.deepEqual(log.notice, [
    { type: "success", text: "Your customer details were updated." },
  ]);
  assert.deepEqual(log.showForm, [false]);
});

test("save with an invalid form: the field errors go back to the form and NO request is sent", async () => {
  fakeBackend({});
  const { log, saveMyDetails } = buildLogic();
  const result = await saveMyDetails(
    goodForm({ firstName: "", contactNumber: "" }),
  );
  assert.equal(result.ok, false);
  assert.ok(result.errors.firstName);
  assert.ok(result.errors.contactNumber);
  assert.equal(calls.length, 0);
  assert.deepEqual(log.record, []);
  assert.deepEqual(log.notice, []);
  assert.deepEqual(log.showForm, []); // the form stays open
});

test("save: a backend 400 is mapped onto the form fields", async () => {
  fakeBackend({
    "PUT /customers/7": () =>
      fail(400, "Please check the fields.", { email: "Email is not valid." }),
  });
  const { log, saveMyDetails } = buildLogic();
  const result = await saveMyDetails(goodForm());
  assert.deepEqual(result, {
    ok: false,
    errors: { email: "Email is not valid." },
  });
  assert.deepEqual(log.record, []);
  assert.deepEqual(log.showForm, []);
});

test("save: a 403 shows its message in the form and changes nothing on the page", async () => {
  fakeBackend({
    "PUT /customers/7": () =>
      fail(403, "You do not have permission to do this."),
  });
  const { log, saveMyDetails } = buildLogic();
  const result = await saveMyDetails(goodForm());
  assert.deepEqual(result, {
    ok: false,
    errors: { general: "You do not have permission to do this." },
  });
  assert.deepEqual(log.record, []);
  assert.deepEqual(log.notice, []);
});

test("save: an unexpected (non-API) error becomes the generic save message instead of crashing", async () => {
  fakeBackend({ "PUT /customers/7": () => ok(null) }); // answer without a customer -> a TypeError inside the service
  const { log, saveMyDetails } = buildLogic();
  const result = await saveMyDetails(goodForm());
  assert.deepEqual(result, {
    ok: false,
    errors: { general: "Something went wrong while saving. Please try again." },
  });
  assert.deepEqual(log.notice, []);
});

test("the customer-record email is saved separately: no login/auth request is ever sent", async () => {
  fakeBackend({ "PUT /customers/7": () => ok(MARIA) });
  const { saveMyDetails } = buildLogic();
  await saveMyDetails(goodForm());
  assert.ok(
    calls.every((c) => c.key.includes("/customers/")),
    "only /customers requests",
  );
  assert.ok(!calls.some((c) => c.key.includes("/auth")));
});

test("ApiError is the error type the load logic relies on", () => {
  assert.equal(new ApiError("x", 403).name, "ApiError");
});
