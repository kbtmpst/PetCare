// SOURCE-LEVEL guard tests for the Customers page (Batch 2B-3).
// IMPORTANT: these tests only READ the source text of the page and its components. They do NOT render React and do NOT
// click anything (there is no browser or React test setup in this project). They guard the rules we agreed on, so
// that a later edit cannot quietly bring back delete buttons or the mock customer service.
// The real behaviour of the page still has to be checked by hand in the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Files saved on Windows may use CRLF line endings. Every source text is turned into LF here, so the checks below
// (including the function extraction) behave the same on Windows, macOS and Linux.
const read = (path) =>
  readFileSync(
    new URL(`../src/presentation/${path}`, import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
const page = read("pages/Customers.jsx");
const table = read("components/customers/CustomerTable.jsx");
const details = read("components/customers/CustomerDetailsModal.jsx");
const form = read("components/customers/CustomerFormModal.jsx");
const customerFiles = {
  "Customers.jsx": page,
  "CustomerTable.jsx": table,
  "CustomerDetailsModal.jsx": details,
  "CustomerFormModal.jsx": form,
};

test("the page uses the API-backed business service, not the mock one", () => {
  assert.match(page, /business\/services\/customerApiService\.js/);
  assert.doesNotMatch(page, /business\/services\/customerService\.js/);
  assert.doesNotMatch(page, /data\/repositories\//); // the page never talks to the data layer directly
});

test("no delete UI or delete logic is left in the Customers page or its components", () => {
  for (const [name, source] of Object.entries(customerFiles)) {
    assert.doesNotMatch(
      source,
      /Trash2|onDelete|deleteCustomer|checkCustomerDeletion|deleteTarget|blockedMessage|MessageDialog|ConfirmDialog|danger-outline/,
      name,
    );
    assert.doesNotMatch(source, /Delete/, name);
  }
});

test("the page still offers Add, View and Edit", () => {
  assert.match(page, /Add Customer/);
  assert.match(page, /onClick=\{openNewForm\}/);
  assert.match(page, /onView=\{/);
  assert.match(page, /onEdit=\{openEditForm\}/);
  assert.match(table, /View \$\{customer\.id\}/);
  assert.match(table, /Edit \$\{customer\.id\}/);
  assert.match(details, /onEdit\(customer\)/);
});

test("create and update go through the API service, and the list is reloaded after both", () => {
  assert.match(page, /updateCustomer\(editingCustomer\.id, form\)/);
  assert.match(page, /createCustomer\(form\)/);
  assert.match(page, /setCustomers\(await getCustomerList\(\)\)/);
  assert.match(page, /await refreshAfterChange\(/);
});

test("the page does not add any permission check of its own (the backend decides)", () => {
  assert.doesNotMatch(page, /useAuth|canManage|role ===|\.role\b/);
});

test("search, sort, summary cards and the filters component are still connected", () => {
  assert.match(page, /filterCustomers\(customers, filters\.search\)/);
  assert.match(page, /sortCustomers\(/);
  assert.match(page, /getCustomerSummary\(customers\)/);
  assert.match(page, /<CustomerFilters/);
  for (const label of [
    "Total Customers",
    "New This Month",
    "Customers with Pets",
    "Registered Pets",
  ])
    assert.match(page, new RegExp(label));
  assert.match(
    page,
    /Showing \{visibleCustomers\.length\} of \{customers\.length\} customers/,
  );
});

test("loading, error with retry, save-failure and empty states are present", () => {
  assert.match(page, /Loading customers/);
  assert.match(page, /Try again/);
  assert.match(page, /onClick=\{loadCustomers\}/);
  assert.match(page, /No customers yet/);
  assert.match(page, /No customers match your search/);
  assert.match(page, /SAVE_FAILED_MESSAGE/);
  assert.match(form, /Saving\.\.\./); // the form keeps its own saving state
});

test("the customer table and details components are used only by the Customers page", () => {
  const found = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (
        /\.jsx?$/.test(entry) &&
        /CustomerTable|CustomerDetailsModal/.test(readFileSync(full, "utf8"))
      )
        found.push(entry);
    }
  })(fileURLToPath(new URL("../src", import.meta.url))); // fileURLToPath is Windows-safe (new URL(...).pathname is not)
  assert.deepEqual(found.sort(), [
    "CustomerDetailsModal.jsx",
    "CustomerTable.jsx",
    "Customers.jsx",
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

test("the Customers page, its components and its service use the real API code and no mock module", async () => {
  await assertNoMockImports([
    "presentation/pages/Customers.jsx",
    "presentation/components/customers/CustomerDetailsModal.jsx",
    "presentation/components/customers/CustomerFilters.jsx",
    "presentation/components/customers/CustomerFormModal.jsx",
    "presentation/components/customers/CustomerTable.jsx",
    "business/services/customerApiService.js",
  ]);
  await assertImports("presentation/pages/Customers.jsx", [
    "customerApiService.js",
  ]);
});

// ---------------------------------------------------------------------------------------------------------------
// "Saved, but the list could not be refreshed" + Retry
//
// These tests take the REAL source text of two functions from Customers.jsx (refreshAfterChange and retryRefresh)
// and run it with fake state setters, so the logic is really executed. They still do NOT render React or click a
// button: that the Retry button is on the screen and wired to retryRefresh is only checked from the source text.
// ---------------------------------------------------------------------------------------------------------------

// Cuts one top-level function of the page out of its source text (it ends at the first "\n  }\n"; line endings were made LF above).
function functionSource(name) {
  const match = page.match(
    new RegExp(`  async function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`),
  );
  assert.ok(match, `${name} was not found in Customers.jsx`);
  return match[0];
}

// Builds the two functions with fake state. "log" records what each setter was called with, in order.
function buildPageLogic({
  getCustomerList,
  refreshProblem = null,
  retryingRefresh = false,
}) {
  const log = { customers: [], problem: [], notice: [], retrying: [] };
  const scope = {
    getCustomerList,
    refreshProblem,
    retryingRefresh,
    setCustomers: (value) => log.customers.push(value),
    setRefreshProblem: (value) => log.problem.push(value),
    setNotice: (value) => log.notice.push(value),
    setRetryingRefresh: (value) => log.retrying.push(value),
  };
  const build = (name) =>
    new Function(...Object.keys(scope), `return (${functionSource(name)});`)(
      ...Object.values(scope),
    );
  return {
    log,
    refreshAfterChange: build("refreshAfterChange"),
    retryRefresh: build("retryRefresh"),
  };
}

const NEW_LIST = [{ id: 1, fullName: "Maria Santos" }];
const SAVED = 'Customer "Maria Santos" added.';

test("save OK and refresh OK: the list is updated and a success notice is shown", async () => {
  const { log, refreshAfterChange } = buildPageLogic({
    getCustomerList: async () => NEW_LIST,
  });
  await refreshAfterChange(SAVED);
  assert.deepEqual(log.customers, [NEW_LIST]);
  assert.deepEqual(log.notice, [{ type: "success", text: SAVED }]);
  assert.deepEqual(log.problem, [null]);
});

test("save OK but refresh FAILS: the save is acknowledged (never an error notice) and a retry is offered", async () => {
  const { log, refreshAfterChange } = buildPageLogic({
    getCustomerList: async () => {
      throw new Error("network");
    },
  });
  await refreshAfterChange(SAVED); // must not throw
  assert.deepEqual(log.customers, []); // the old list is left as it is
  assert.deepEqual(log.problem, [{ savedText: SAVED, retryFailed: false }]);
  assert.ok(
    log.notice.every((n) => n === null),
    "no error notice may say the save failed",
  );
});

test("Retry succeeds: the list is updated, a success notice names the saved customer, and the warning goes away", async () => {
  const problem = { savedText: SAVED, retryFailed: false };
  const { log, retryRefresh } = buildPageLogic({
    getCustomerList: async () => NEW_LIST,
    refreshProblem: problem,
  });
  await retryRefresh();
  assert.deepEqual(log.customers, [NEW_LIST]);
  assert.deepEqual(log.notice, [
    { type: "success", text: `${SAVED} The customer list is now up to date.` },
  ]);
  assert.deepEqual(log.problem, [null]);
  assert.deepEqual(log.retrying, [true, false]); // the button is disabled while it works, and enabled again after
});

test("Retry fails again: the warning stays, says the list still could not be loaded, and Retry works again", async () => {
  let attempts = 0;
  const problem = { savedText: SAVED, retryFailed: false };
  const { log, retryRefresh } = buildPageLogic({
    getCustomerList: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("network");
      return NEW_LIST;
    },
    refreshProblem: problem,
  });

  await retryRefresh(); // 1st retry fails
  assert.equal(log.problem.length, 1);
  assert.equal(typeof log.problem[0], "function"); // a "keep the old problem and add retryFailed" update
  assert.deepEqual(log.problem[0](problem), {
    savedText: SAVED,
    retryFailed: true,
  });
  assert.deepEqual(log.customers, []);
  assert.deepEqual(log.notice, []);
  assert.deepEqual(log.retrying, [true, false]); // enabled again, so the user can click Retry again

  await retryRefresh(); // 2nd retry fails
  await retryRefresh(); // 3rd retry works
  assert.equal(attempts, 3);
  assert.deepEqual(log.customers, [NEW_LIST]);
  assert.deepEqual(log.notice, [
    { type: "success", text: `${SAVED} The customer list is now up to date.` },
  ]);
  assert.equal(log.problem.at(-1), null);
});

test("a second click while a retry is running does nothing", async () => {
  let requests = 0;
  const { log, retryRefresh } = buildPageLogic({
    getCustomerList: async () => {
      requests += 1;
      return NEW_LIST;
    },
    refreshProblem: { savedText: SAVED, retryFailed: false },
    retryingRefresh: true,
  });
  await retryRefresh();
  assert.equal(requests, 0);
  assert.deepEqual(log.retrying, []);
});

test("the Retry banner is in the page, wired to retryRefresh, and the old 'reload the page' advice is gone", () => {
  assert.match(page, /\{refreshProblem && \(/);
  assert.match(page, /onClick=\{retryRefresh\}/);
  assert.match(page, /disabled=\{retryingRefresh\}/);
  assert.match(page, /\{retryingRefresh \? "Retrying\.\.\." : "Retry"\}/);
  assert.match(
    page,
    /The\s+change\s+was\s+saved\s+successfully,\s+but\s+the\s+customer\s+list\s+could\s+not\s+be\s+refreshed/,
  ); // JSX may split the sentence over lines
  assert.match(page, /refreshProblem\.retryFailed/);
  assert.doesNotMatch(page, /Please reload the page/);
});
