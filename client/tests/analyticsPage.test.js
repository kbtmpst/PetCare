// Tests for the Analytics page (Analytics on real data, T7).
// IMPORTANT: there is no browser or React test setup in this project, so these tests do NOT render React and do NOT
// click anything. They do two things:
//   1. SOURCE-LEVEL guards: they read the source text and check the wiring and the rules we agreed on.
//   2. LOGIC tests: they take the REAL source text of the page's handleRetry function and run it with fake state.
// That the charts are drawn, the filter works on screen and the layout looks right still has to be checked by hand.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canAccess } from "../src/business/services/accessService.js";

const read = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
const page = read("presentation/pages/Analytics.jsx");
const tight = (text) =>
  text
    .replace(/\{" "\}/g, "")
    .replace(/\s+/g, "")
    .replace(/,([)}\]])/g, "$1");
const has = (source, text) => tight(source).includes(tight(text));

test("the page gets its data from the analytics service only (no data layer, no mock, no other service)", () => {
  assert.match(
    page,
    /\} from "\.\.\/\.\.\/business\/services\/analyticsService\.js"/,
  );
  for (const name of [
    "DATE_RANGE_PRESETS",
    "DEFAULT_DATE_FILTER",
    "getAnalytics",
    "resolveDateRange",
  ]) {
    assert.ok(has(page, name), name);
  }
  assert.doesNotMatch(
    page,
    /data\/repositories\/|data\/mock|sampleData|business\/services\/(?!analyticsService)/,
  );
  assert.doesNotMatch(
    page,
    /transactionPageService|transactionApiService|revenue\.js/,
  );
});

test("Analytics is for admins only (route rules are unchanged)", () => {
  assert.equal(canAccess("admin", "/analytics"), true);
  assert.equal(canAccess("staff", "/analytics"), false);
  assert.equal(canAccess("customer", "/analytics"), false);
});

test("the cards, the charts, their descriptions and their empty messages are still there", () => {
  for (const label of [
    "Total Revenue",
    "Total Appointments",
    "Completed Appointments",
    "Total Customers",
  ]) {
    assert.ok(has(page, `label="${label}"`), label);
  }
  for (const title of [
    "Revenue Trend",
    "Appointment Trend",
    "Popular Services",
    "Appointment Status",
    "Payment Breakdown",
  ]) {
    assert.ok(has(page, `title="${title}"`), title);
  }
  for (const text of [
    "Paid transactions by ${trendPeriod}, counted on the day they were paid.",
    "Most booked services. Cancelled appointments are not counted.",
    "Paid transactions by payment method.",
    "No paid transactions in this date range.",
    "No appointments in this date range.",
    "No bookings in this date range.",
  ]) {
    assert.ok(has(page, text), text);
  }
  assert.ok(
    has(page, "mt-4 grid grid-cols-2 gap-3 sm:mt-6 sm:gap-4 xl:grid-cols-4"),
  );
  assert.ok(
    has(page, "<DateRangeFilter filter={filter} presets={DATE_RANGE_PRESETS}"),
  );
});

test("revenue and the payment breakdown come from the service's numbers (paid only), not from the page", () => {
  assert.ok(has(page, "value={formatCurrency(stats.totalRevenue)}"));
  assert.ok(has(page, "data={data.revenueTrend}"));
  assert.ok(has(page, "const paymentBars = data.paymentBreakdown.map("));
  assert.ok(has(page, "isEmpty={!has.revenue}"));
  assert.ok(has(page, "isEmpty={!has.payments}"));
});

test("the analytics are loaded again whenever the date range changes, and when Try again is clicked", () => {
  assert.ok(has(page, "getAnalytics(check.range)"));
  assert.ok(has(page, "}, [filter, reloadCount]);"));
});

test("an old answer is ignored when the user already picked another range (the stale-answer protection is kept)", () => {
  assert.ok(has(page, "let cancelled = false;"));
  assert.ok(has(page, "if (cancelled) return;"));
  assert.ok(has(page, "if (!cancelled) {"));
  assert.ok(has(page, "return () => { cancelled = true; };"));
});

test("an invalid or half-filled custom range keeps the last valid numbers and shows the message", () => {
  assert.ok(
    has(page, 'const filterError = resolved.ok ? "" : resolved.error;'),
  );
  assert.ok(has(page, "if (!check.ok) return;"));
  assert.ok(has(page, "error={filterError}"));
});

test("a failed load shows the server's message with a Try again button; unexpected errors show the generic message", () => {
  assert.ok(
    has(
      page,
      'error?.name === "ApiError" ? error.message : "Could not load analytics. Please try again."',
    ),
  );
  assert.ok(has(page, 'role="alert"'));
  assert.ok(
    has(
      page,
      '<Button variant="secondary" onClick={handleRetry}>Try again</Button>',
    ),
  );
  assert.ok(has(page, "Loading analytics..."));
});

// ---- Logic: Try again ------------------------------------------------------------------------------------------

function functionSource(name) {
  const match = page.match(
    new RegExp(
      `  (?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`,
    ),
  );
  assert.ok(match, `${name} was not found in Analytics.jsx`);
  return match[0];
}

test("Try again: clears the error and the old numbers, and asks for one more load", () => {
  const log = { error: [], data: [], count: [] };
  const scope = {
    setLoadError: (v) => log.error.push(v),
    setData: (v) => log.data.push(v),
    setReloadCount: (update) => log.count.push(update(4)),
  };
  const { handleRetry } = new Function(
    ...Object.keys(scope),
    `${functionSource("handleRetry")}\n return { handleRetry };`,
  )(...Object.values(scope));
  handleRetry();
  assert.deepEqual(log.error, [""]);
  assert.deepEqual(log.data, [null]);
  assert.deepEqual(log.count, [5]);
});

// ---- Regression ------------------------------------------------------------------------------------------------

test("the Transactions page and the T4-T6 files do not use Analytics or Dashboard code", () => {
  for (const path of [
    "presentation/pages/Transactions.jsx",
    "business/services/transactionPageService.js",
    "business/services/transactionApiService.js",
    "data/repositories/transactionApiRepository.js",
  ]) {
    assert.doesNotMatch(
      read(path),
      /analyticsService|dashboardService|utils\/revenue\.js/,
      path,
    );
  }
});

test("the chart components are not changed to need anything new (they still receive plain data and labels)", () => {
  for (const path of [
    "presentation/components/analytics/ChartCard.jsx",
    "presentation/components/analytics/TrendChart.jsx",
    "presentation/components/analytics/HorizontalBarChart.jsx",
    "presentation/components/analytics/DateRangeFilter.jsx",
    "presentation/components/dashboard/AppointmentList.jsx",
  ]) {
    assert.doesNotMatch(
      read(path),
      /business\/services\/|data\/repositories\//,
      path,
    );
  }
});
