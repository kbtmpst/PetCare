// Tests the Analytics business layer (analyticsService) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
// "Today" is pretended to be Monday 2026-11-30 for the date ranges, so the results never depend on the real date.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../src/data/api/apiClient.js";
import { saveToken, clearToken } from "../src/data/storage/tokenStorage.js";
import { getTransactionSummary } from "../src/business/services/transactionPageService.js";
import * as analytics from "../src/business/services/analyticsService.js";

const BASE = "http://localhost:5000/api";
const TODAY = new Date(2026, 10, 30); // Monday 30 November 2026
let calls;

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const ok = (data) =>
  jsonResponse(200, { status: "ok", count: data.length, data });
const fail = (status, message) =>
  jsonResponse(status, { status: "error", message });

function fakeBackend(routes) {
  calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const key = `${options.method} ${url.replace(BASE, "")}`;
    calls.push(key);
    if (!routes[key]) throw new Error(`unexpected request: ${key}`);
    return routes[key](options);
  };
}

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

const range = (filter) => analytics.resolveDateRange(filter, TODAY);

// ---- The date range ----------------------------------------------------------------------------------------------

test("presets: today, last 7 days, last 30 days, this month, last month, this year", () => {
  const cases = [
    [{ preset: "today" }, "2026-11-30", "2026-11-30", 1],
    [{ preset: "last7" }, "2026-11-24", "2026-11-30", 7],
    [{ preset: "last30" }, "2026-11-01", "2026-11-30", 30],
    [{ preset: "thisMonth" }, "2026-11-01", "2026-11-30", 30],
    [{ preset: "lastMonth" }, "2026-10-01", "2026-10-31", 31],
    [{ preset: "thisYear" }, "2026-01-01", "2026-12-31", 365],
  ];
  for (const [filter, start, end, days] of cases) {
    const result = range(filter);
    assert.equal(result.ok, true, filter.preset);
    assert.deepEqual(
      [result.range.start, result.range.end, result.range.days],
      [start, end, days],
      filter.preset,
    );
  }
});

test("last month works across a year boundary (January -> December of the year before)", () => {
  const result = analytics.resolveDateRange(
    { preset: "lastMonth" },
    new Date(2027, 0, 15),
  );
  assert.deepEqual(
    [result.range.start, result.range.end],
    ["2026-12-01", "2026-12-31"],
  );
});

test("the range label is readable", () => {
  assert.ok(range({ preset: "today" }).range.label.includes("Nov 30, 2026"));
  const label = range({ preset: "last7" }).range.label;
  assert.ok(label.includes("Nov 24") && label.includes("Nov 30, 2026"));
});

test("custom range: valid dates are accepted as they are", () => {
  const result = range({
    preset: "custom",
    start: "2026-09-01",
    end: "2026-12-09",
  });
  assert.deepEqual(
    [result.ok, result.range.start, result.range.end, result.range.days],
    [true, "2026-09-01", "2026-12-09", 100],
  );
});

test("custom range: missing, invalid, backwards or too long dates give a message and no range", () => {
  const bad = [
    [
      { preset: "custom", start: "", end: "2026-11-30" },
      "Please choose both a start date and an end date.",
    ],
    [
      { preset: "custom", start: "2026-11-01", end: "" },
      "Please choose both a start date and an end date.",
    ],
    [
      { preset: "custom", start: "2026-02-31", end: "2026-03-01" },
      "Please enter valid dates.",
    ],
    [
      { preset: "custom", start: "11/01/2026", end: "2026-11-30" },
      "Please enter valid dates.",
    ],
    [
      { preset: "custom", start: "2026-12-01", end: "2026-11-01" },
      "The start date cannot be after the end date.",
    ],
    [
      { preset: "custom", start: "2000-01-01", end: "2026-11-30" },
      "Please choose a range of 10 years or less.",
    ],
    [{ preset: "nonsense" }, "Unknown date range."],
  ];
  for (const [filter, message] of bad)
    assert.deepEqual(
      range(filter),
      { ok: false, error: message },
      JSON.stringify(filter),
    );
});

test("the default filter is the last 30 days and the presets include every choice", () => {
  assert.deepEqual(analytics.DEFAULT_DATE_FILTER, {
    preset: "last30",
    start: "",
    end: "",
  });
  assert.deepEqual(
    analytics.DATE_RANGE_PRESETS.map((p) => p.value),
    [
      "today",
      "last7",
      "last30",
      "thisMonth",
      "lastMonth",
      "thisYear",
      "custom",
    ],
  );
});

// ---- The calculation ---------------------------------------------------------------------------------------------

const appt = (id, date, status, serviceId, service, extra = {}) => ({
  id,
  petId: 5,
  customerId: 4,
  serviceId,
  service,
  price: 800,
  date,
  time: "09:00",
  status,
  ...extra,
});
const trx = (id, status, amount, paidDate, paymentMethod, extra = {}) => ({
  id,
  appointmentId: 1,
  serviceName: "x",
  amount,
  paymentMethod,
  status,
  date: "2026-11-01",
  paidDate,
  ...extra,
});

const SOURCES = {
  appointments: [
    appt(1, "2026-11-30", "Completed", 1, "Full Grooming"),
    appt(2, "2026-11-30", "Pending", 1, "Full Grooming"),
    appt(3, "2026-11-15", "Completed", 2, "Nail Trim"),
    appt(4, "2026-11-10", "Cancelled", 2, "Nail Trim"),
    appt(5, "2026-10-20", "Completed", 1, "Full Grooming"), // outside the range
    appt(6, "2026-11-05", "In Progress", 3, "Old Service"), // its service no longer exists
  ],
  transactions: [
    trx(1, "Paid", 800, "2026-11-30", "Cash"),
    trx(2, "Paid", 300.5, "2026-11-15", "GCash"),
    trx(3, "Pending", 450, "", ""),
    trx(4, "Refunded", 200, "2026-11-10", "Cash"),
    trx(5, "Paid", 500, "2026-10-20", "Card"), // paid before the range
  ],
  customers: [
    { id: 1, dateRegistered: "2026-11-12" },
    { id: 2, dateRegistered: "2026-09-01" },
  ],
  services: [
    { id: 1, name: "Full Grooming (renamed)" },
    { id: 2, name: "Nail Trim" },
  ],
};
const LAST30 = range({ preset: "last30" }).range;
const calc = (sources = SOURCES, r = LAST30) =>
  analytics.calculateAnalytics(sources, r);

test("revenue is PAID transactions only: pending and refunded are left out, and a payment before the range is left out", () => {
  const { stats } = calc();
  assert.equal(stats.totalRevenue, 1100.5);
  assert.equal(stats.paidCount, 2);
  assert.equal(stats.averageTransaction, 550); // 1100.5 / 2 = 550.25, rounded
});

test("revenue is counted on the PAID date, not the appointment or creation date", () => {
  const sources = {
    ...SOURCES,
    transactions: [
      trx(1, "Paid", 900, "2026-11-30", "Cash", { date: "2026-01-01" }),
    ],
  };
  assert.equal(calc(sources).stats.totalRevenue, 900);
  const october = analytics.calculateAnalytics(
    sources,
    range({ preset: "lastMonth" }).range,
  );
  assert.equal(october.stats.totalRevenue, 0);
});

test("a refunded transaction is never revenue, even if it was paid inside the range", () => {
  const sources = {
    ...SOURCES,
    transactions: [trx(1, "Refunded", 700, "2026-11-30", "Cash")],
  };
  const result = calc(sources);
  assert.equal(result.stats.totalRevenue, 0);
  assert.equal(result.has.revenue, false);
  assert.equal(result.has.payments, false);
});

test("a completed appointment that is not paid yet counts as completed but adds no revenue (no double counting)", () => {
  const sources = {
    ...SOURCES,
    appointments: [
      appt(1, "2026-11-30", "Completed", 1, "Full Grooming", { price: 800 }),
    ],
    transactions: [trx(1, "Pending", 800, "", "")],
  };
  const result = calc(sources);
  assert.equal(result.stats.completedAppointments, 1);
  assert.equal(result.stats.totalRevenue, 0);
});

test("revenue never comes from appointment prices: appointments without any transaction give 0", () => {
  const result = calc({ ...SOURCES, transactions: [] });
  assert.equal(result.stats.totalRevenue, 0);
  assert.equal(result.stats.totalAppointments, 5);
});

test("appointment numbers come from the appointments in the range: total, completed and the completion rate", () => {
  const { stats } = calc();
  assert.equal(stats.totalAppointments, 5); // appointment 5 is in October
  assert.equal(stats.completedAppointments, 2);
  assert.equal(stats.completionRate, 40);
});

test("customers: the total, and how many registered inside the range", () => {
  const { stats } = calc();
  assert.equal(stats.totalCustomers, 2);
  assert.equal(stats.newCustomers, 1);
});

test("with nothing in the range everything is 0 and every 'has' flag is false (the page shows its empty states)", () => {
  const result = calc({
    appointments: [],
    transactions: [],
    customers: [],
    services: [],
  });
  assert.deepEqual(result.stats, {
    totalRevenue: 0,
    paidCount: 0,
    averageTransaction: 0,
    totalAppointments: 0,
    completedAppointments: 0,
    completionRate: 0,
    totalCustomers: 0,
    newCustomers: 0,
  });
  assert.deepEqual(result.has, {
    revenue: false,
    appointments: false,
    popularServices: false,
    payments: false,
  });
  assert.deepEqual(result.popularServices, []);
  assert.deepEqual(result.paymentBreakdown, []);
});

test("daily trend (a 30-day range): every day has a bucket, quiet days are 0, values land on the right day", () => {
  const result = calc();
  assert.equal(result.granularity, "day");
  assert.equal(result.revenueTrend.length, 30);
  const byKey = (list, key) => list.find((b) => b.key === key).value;
  assert.equal(byKey(result.revenueTrend, "2026-11-30"), 800);
  assert.equal(byKey(result.revenueTrend, "2026-11-15"), 300.5);
  assert.equal(byKey(result.revenueTrend, "2026-11-10"), 0); // refunded: not revenue
  assert.equal(
    result.revenueTrend.reduce((sum, b) => sum + b.value, 0),
    result.stats.totalRevenue,
  );
  assert.equal(byKey(result.appointmentTrend, "2026-11-30"), 2);
  assert.equal(byKey(result.appointmentTrend, "2026-11-10"), 1); // the cancelled one still shows in the trend
  assert.equal(
    result.appointmentTrend.reduce((sum, b) => sum + b.value, 0),
    result.stats.totalAppointments,
  );
});

test("weekly trend (a 100-day custom range): weeks start on Monday", () => {
  const result = calc(
    SOURCES,
    range({ preset: "custom", start: "2026-09-01", end: "2026-12-09" }).range,
  );
  assert.equal(result.granularity, "week");
  assert.equal(result.revenueTrend.length, 15);
  assert.equal(result.revenueTrend[0].key, "2026-08-31"); // the Monday before Tuesday 1 September
  assert.equal(
    result.revenueTrend.find((b) => b.key === "2026-11-30").value,
    800,
  );
  assert.ok(result.revenueTrend[0].tooltipLabel.startsWith("Week of"));
});

test("monthly trend (this year): 12 months, revenue grouped by the month it was paid", () => {
  const result = calc(SOURCES, range({ preset: "thisYear" }).range);
  assert.equal(result.granularity, "month");
  assert.equal(result.revenueTrend.length, 12);
  assert.equal(
    result.revenueTrend.find((b) => b.key === "2026-11-01").value,
    1100.5,
  );
  assert.equal(
    result.revenueTrend.find((b) => b.key === "2026-10-01").value,
    500,
  );
  assert.equal(result.stats.totalRevenue, 1600.5);
});

test("popular services: grouped by service, cancelled not counted, current name used, ties by name, deleted service uses its saved name", () => {
  assert.deepEqual(calc().popularServices, [
    { name: "Full Grooming (renamed)", value: 2 },
    { name: "Nail Trim", value: 1 },
    { name: "Old Service", value: 1 },
  ]);
});

test("popular services show at most 8 services", () => {
  const appointments = Array.from({ length: 12 }, (_, i) =>
    appt(
      i + 1,
      "2026-11-10",
      "Completed",
      i + 1,
      `Service ${String(i).padStart(2, "0")}`,
    ),
  );
  assert.equal(
    calc({ ...SOURCES, appointments, services: [] }).popularServices.length,
    8,
  );
});

test("status breakdown has one entry per status (zero counts kept), in the project's order", () => {
  assert.deepEqual(calc().statusBreakdown, [
    { name: "Pending", value: 1 },
    { name: "Confirmed", value: 0 },
    { name: "In Progress", value: 1 },
    { name: "Completed", value: 2 },
    { name: "Cancelled", value: 1 },
  ]);
});

test("payment breakdown: Paid transactions per method with their pesos and counts; methods with no payments are left out", () => {
  assert.deepEqual(calc().paymentBreakdown, [
    { name: "Cash", value: 800, count: 1 }, // the refunded 200 is not counted
    { name: "GCash", value: 300.5, count: 1 },
  ]);
});

test("the revenue on the Dashboard side and the T6 Transactions summary agree on the same data", () => {
  const all = {
    ...SOURCES,
    transactions: SOURCES.transactions.map((t) => ({ ...t })),
  };
  const wide = range({
    preset: "custom",
    start: "2026-01-01",
    end: "2026-12-31",
  }).range;
  assert.equal(
    calc(all, wide).stats.totalRevenue,
    getTransactionSummary(all.transactions).totalRevenue,
  );
});

test("calculating does not change the data it was given", () => {
  const before = JSON.stringify(SOURCES);
  calc();
  assert.equal(JSON.stringify(SOURCES), before);
});

// ---- Loading from the backend ------------------------------------------------------------------------------------

const routes = (overrides = {}) => ({
  "GET /appointments": () => ok(SOURCES.appointments),
  "GET /transactions": () => ok(SOURCES.transactions),
  "GET /customers": () => ok(SOURCES.customers),
  "GET /services": () => ok(SOURCES.services),
  ...overrides,
});

test("loadAnalyticsSources reads exactly the four real sources and returns them as they are", async () => {
  fakeBackend(routes());
  const sources = await analytics.loadAnalyticsSources();
  assert.deepEqual(calls.sort(), [
    "GET /appointments",
    "GET /customers",
    "GET /services",
    "GET /transactions",
  ]);
  assert.deepEqual(sources, SOURCES);
});

test("the four requests are sent together, before any of them has answered", async () => {
  const started = [];
  const release = [];
  const hold = (name, data) => () => {
    started.push(name);
    return new Promise((resolve) => release.push(() => resolve(ok(data))));
  };
  fakeBackend({
    "GET /appointments": hold("a", []),
    "GET /transactions": hold("t", []),
    "GET /customers": hold("c", []),
    "GET /services": hold("s", []),
  });
  const pending = analytics.loadAnalyticsSources();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(started.sort(), ["a", "c", "s", "t"]);
  release.forEach((fn) => fn());
  await pending;
});

test("getAnalytics = load + calculate, and returns the range it was given", async () => {
  fakeBackend(routes());
  const result = await analytics.getAnalytics(LAST30);
  assert.deepEqual(result, calc());
  assert.equal(result.range, LAST30);
});

test("if ANY of the four requests fails, getAnalytics fails with that ApiError (no partial numbers)", async () => {
  for (const [route, status, message] of [
    ["GET /appointments", 500, "Something went wrong on the server."],
    ["GET /transactions", 403, "You do not have permission to do this."],
    ["GET /customers", 500, "Something went wrong on the server."],
    ["GET /services", 500, "Something went wrong on the server."],
  ]) {
    fakeBackend(routes({ [route]: () => fail(status, message) }));
    await assert.rejects(
      () => analytics.getAnalytics(LAST30),
      (e) =>
        e instanceof ApiError && e.status === status && e.message === message,
      route,
    );
  }
});

test("when the server cannot be reached the load fails with status 0", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    () => analytics.getAnalytics(LAST30),
    (e) => e instanceof ApiError && e.status === 0,
  );
});

// ---- Imports and scope -------------------------------------------------------------------------------------------

test("revenue trend buckets are rounded to cents (0.1 + 0.2 is 0.3, not 0.30000000000000004)", () => {
  const sources = {
    ...SOURCES,
    transactions: [
      trx(51, "Paid", 0.1, "2026-11-20", "Cash"),
      trx(52, "Paid", 0.2, "2026-11-20", "Cash"),
    ],
  };
  const bucket = calc(sources).revenueTrend.find((b) => b.key === "2026-11-20");
  assert.equal(bucket.value, 0.3);
});

test("the service uses the real API data layer and the shared revenue rules, and no mock files", () => {
  const source = readFileSync(
    new URL("../src/business/services/analyticsService.js", import.meta.url),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  const imports = source.match(/^import[^;]*;/gm) || [];
  for (const expected of [
    "appointmentApiRepository",
    "customerApiRepository",
    "serviceApiRepository",
    "transactionApiService",
    "appointmentApiService",
    "utils/revenue.js",
  ]) {
    assert.ok(
      imports.some((statement) => statement.includes(expected)),
      expected,
    );
  }
  assert.doesNotMatch(
    source,
    /data\/mock|sampleData|repositories\/(appointment|transaction|customer|service|pet)Repository\.js|services\/(appointment|transaction|customer|service|pet)Service\.js/,
  );
  assert.doesNotMatch(
    source,
    /transactionApiRepository|transactionPageService|presentation\/|react|localStorage|fetch\(/,
  );
});

test("the service has exactly these exports", () => {
  assert.deepEqual(Object.keys(analytics).sort(), [
    "DATE_RANGE_PRESETS",
    "DEFAULT_DATE_FILTER",
    "calculateAnalytics",
    "getAnalytics",
    "loadAnalyticsSources",
    "resolveDateRange",
  ]);
});
