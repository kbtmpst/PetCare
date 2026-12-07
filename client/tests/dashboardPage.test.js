// Tests for the Dashboard page (Dashboard on real data, T7).
// IMPORTANT: there is no browser or React test setup in this project, so these tests do NOT render React and do NOT
// click anything. They do two things:
//   1. SOURCE-LEVEL guards: they read the source text and check the wiring and the rules we agreed on.
//   2. LOGIC tests: they take the REAL source text of the page's loadDashboard function and run it with fake state
//      and a fake business layer, so the logic is really executed.
// That the charts are drawn and the layout looks right still has to be checked by hand in the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canAccess } from "../src/business/services/accessService.js";

// Files saved on Windows may use CRLF line endings. Every source text is turned into LF here.
const read = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
const page = read("presentation/pages/Dashboard.jsx");
// ALL spaces and line breaks are removed (and a trailing comma before a closing bracket), so a check does not care
// how a code formatter wrapped a line. "has(source, text)" = the source contains that text.
const tight = (text) =>
  text
    .replace(/\{" "\}/g, "")
    .replace(/\s+/g, "")
    .replace(/,([)}\]])/g, "$1");
const has = (source, text) => tight(source).includes(tight(text));

// ---------------------------------------------------------------------------------------------------------------
// Wiring (source text)
// ---------------------------------------------------------------------------------------------------------------

test("the page gets its data from the dashboard service only (no data layer, no mock, no other service)", () => {
  assert.match(
    page,
    /import \{ getDashboardData \} from "\.\.\/\.\.\/business\/services\/dashboardService\.js"/,
  );
  assert.doesNotMatch(
    page,
    /data\/repositories\/|data\/mock|sampleData|business\/services\/(?!dashboardService)/,
  );
  assert.doesNotMatch(
    page,
    /transactionPageService|transactionApiService|revenue\.js/,
  );
});

test("the Dashboard still has the same cards, lists, charts and messages", () => {
  for (const label of [
    "Today's Appointments",
    "Pending Appointments",
    "Completed Today",
    "Total Customers",
    "Total Pets",
    "Today's Revenue",
  ]) {
    assert.ok(has(page, `label="${label}"`), label);
  }
  for (const title of [
    "Today's Schedule",
    "Popular Services (last 6 months)",
    "Upcoming Appointments",
    "Recent Appointments",
    "Monthly Revenue (last 6 months)",
  ]) {
    assert.ok(has(page, `title="${title}"`), title);
  }
  for (const text of [
    "No appointments scheduled for today.",
    "No upcoming appointments.",
    "No recent appointments yet.",
    "No bookings in the last 6 months.",
    "No paid transactions in the last 6 months.",
  ]) {
    assert.ok(has(page, text), text);
  }
  assert.ok(has(page, "grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3"));
  assert.ok(has(page, "<AppointmentList appointments={schedule}"));
  assert.ok(has(page, "<AppointmentList appointments={upcoming} showDate"));
  assert.ok(has(page, "<AppointmentList appointments={recent} showDate"));
  assert.ok(has(page, 'to="/appointments"'));
});

test("the revenue card says 'total paid' and the charts still read the revenue and bookings from the service's fields", () => {
  assert.ok(
    has(page, "hint={`${formatCurrency(stats.totalRevenue)} total paid`}"),
  );
  assert.ok(has(page, "value={formatCurrency(stats.todayRevenue)}"));
  assert.ok(has(page, "data={monthlyRevenue}"));
  assert.ok(has(page, "data={popularServices}"));
  assert.ok(has(page, 'dataKey="revenue"'));
  assert.ok(has(page, 'dataKey="count"'));
});

test("loading, a load error with a Try again button, and the page still renders when the data is there", () => {
  assert.ok(has(page, "Loading dashboard..."));
  assert.ok(has(page, 'role="alert"'));
  assert.ok(
    has(
      page,
      '<Button variant="secondary" onClick={loadDashboard}>Try again</Button>',
    ),
  );
  assert.ok(
    has(
      page,
      'caught?.name === "ApiError" ? caught.message : "Could not load the dashboard. Please try again."',
    ),
  );
});

test("the Dashboard page does not ask for the logged-in user: it is for admin and staff and the service needs no viewer", () => {
  assert.doesNotMatch(page, /useAuth/);
  assert.ok(has(page, "setData(await getDashboardData())"));
});

test("customers still get CustomerHome, and Analytics is still admin only (route rules are unchanged)", () => {
  const app = read("presentation/App.jsx");
  assert.ok(
    has(app, 'user.role === "customer" ? <CustomerHome /> : <Dashboard />'),
  );
  assert.equal(canAccess("admin", "/dashboard"), true);
  assert.equal(canAccess("staff", "/dashboard"), true);
  assert.equal(canAccess("customer", "/dashboard"), true); // the route is open, but a customer is shown CustomerHome
  assert.equal(canAccess("admin", "/analytics"), true);
  assert.equal(canAccess("staff", "/analytics"), false);
  assert.equal(canAccess("customer", "/analytics"), false);
});

test("CustomerHome does not use any transaction, dashboard or analytics code", () => {
  const home = read("presentation/pages/CustomerHome.jsx");
  assert.doesNotMatch(
    home,
    /transaction|dashboardService|analyticsService|revenue/i,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Regression: the Transactions integration and the mock files are untouched
// ---------------------------------------------------------------------------------------------------------------

test("the Transactions page and its services do not use the Dashboard, Analytics or revenue code, and still use T4-T6", () => {
  const transactionsPage = read("presentation/pages/Transactions.jsx");
  const pageService = read("business/services/transactionPageService.js");
  const apiService = read("business/services/transactionApiService.js");
  const repo = read("data/repositories/transactionApiRepository.js");
  for (const source of [transactionsPage, pageService, apiService, repo]) {
    assert.doesNotMatch(
      source,
      /dashboardService|analyticsService|utils\/revenue\.js/,
    );
  }
  assert.match(
    transactionsPage,
    /business\/services\/transactionPageService\.js/,
  );
  assert.match(pageService, /from "\.\/transactionApiService\.js"/);
  assert.match(apiService, /transactionApiRepository\.js/);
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

test("the Dashboard page, its list component and the services behind it use the real API code and no mock module", async () => {
  await assertNoMockImports([
    "presentation/pages/Dashboard.jsx",
    "presentation/components/dashboard/AppointmentList.jsx",
    "business/services/dashboardService.js",
    "business/services/analyticsService.js",
  ]);
  await assertImports("business/services/dashboardService.js", [
    "appointmentApiRepository.js",
    "petApiRepository.js",
    "customerApiRepository.js",
    "serviceApiRepository.js",
    "transactionApiService.js",
  ]);
  await assertImports("business/services/analyticsService.js", [
    "appointmentApiRepository.js",
    "customerApiRepository.js",
    "serviceApiRepository.js",
    "transactionApiService.js",
  ]);
});

// ---------------------------------------------------------------------------------------------------------------
// LOGIC tests: the real source of loadDashboard, run with fake state and a fake business layer
// ---------------------------------------------------------------------------------------------------------------

function functionSource(name) {
  const match = page.match(
    new RegExp(
      `  (?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`,
    ),
  );
  assert.ok(match, `${name} was not found in Dashboard.jsx`);
  return match[0];
}

function buildPage(getDashboardData) {
  const log = { data: [], loading: [], error: [] };
  const scope = {
    getDashboardData,
    setData: (v) => log.data.push(v),
    setLoading: (v) => log.loading.push(v),
    setError: (v) => log.error.push(v),
  };
  const body = `${functionSource("loadDashboard")}\n return { loadDashboard };`;
  const { loadDashboard } = new Function(...Object.keys(scope), body)(
    ...Object.values(scope),
  );
  return { log, loadDashboard };
}

const DATA = { stats: {}, schedule: [] };

test("load: the data is stored, the old error is cleared and loading ends", async () => {
  const { log, loadDashboard } = buildPage(async () => DATA);
  await loadDashboard();
  assert.deepEqual(log.data, [DATA]);
  assert.deepEqual(log.loading, [true, false]);
  assert.deepEqual(log.error, [""]);
});

test("load: if the dashboard fails (any of the five requests), the server's message is shown and nothing is stored", async () => {
  const error = Object.assign(
    new Error(
      "Cannot reach the server. Please check that the PetCare backend is running.",
    ),
    { name: "ApiError", status: 0 },
  );
  const { log, loadDashboard } = buildPage(async () => {
    throw error;
  });
  await loadDashboard();
  assert.deepEqual(log.error, ["", error.message]);
  assert.deepEqual(log.data, []);
  assert.deepEqual(log.loading, [true, false]);
});

test("load: an unexpected (non-API) error becomes the generic message", async () => {
  const { log, loadDashboard } = buildPage(async () => {
    throw new TypeError("x is undefined");
  });
  await loadDashboard();
  assert.equal(
    log.error.at(-1),
    "Could not load the dashboard. Please try again.",
  );
});

test("load: Try again clears the old error first, loads again and can succeed", async () => {
  let attempt = 0;
  const { log, loadDashboard } = buildPage(async () => {
    attempt += 1;
    if (attempt === 1)
      throw Object.assign(new Error("Something went wrong on the server."), {
        name: "ApiError",
        status: 500,
      });
    return DATA;
  });
  await loadDashboard();
  await loadDashboard();
  assert.deepEqual(log.error, ["", "Something went wrong on the server.", ""]);
  assert.deepEqual(log.data, [DATA]);
  assert.deepEqual(log.loading, [true, false, true, false]);
});
