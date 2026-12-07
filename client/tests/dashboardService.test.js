// Tests the Dashboard business layer (dashboardService) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
// The dashboard works with the real "today", so every date below is worked out from today.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../src/data/api/apiClient.js";
import { saveToken, clearToken } from "../src/data/storage/tokenStorage.js";
import { toISODate } from "../src/business/utils/format.js";
import { getTransactionSummary } from "../src/business/services/transactionPageService.js";
import { getAppointmentList } from "../src/business/services/appointmentApiService.js";
import {
  getAnalytics,
  resolveDateRange,
} from "../src/business/services/analyticsService.js";
import * as dashboard from "../src/business/services/dashboardService.js";

const BASE = "http://localhost:5000/api";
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

// ---- Dates worked out from today ---------------------------------------------------------------------------------

const daysFromToday = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return toISODate(d);
};
const TODAY = daysFromToday(0);
const MONTH_OFFSET = (n, day = 15) =>
  toISODate(new Date(new Date().getFullYear(), new Date().getMonth() - n, day));

const appt = (id, date, time, status, extra = {}) => ({
  id,
  petId: 5,
  customerId: 4,
  serviceId: 1,
  service: "Full Grooming",
  price: 800,
  date,
  time,
  status,
  ...extra,
});
const trx = (id, status, amount, paidDate, extra = {}) => ({
  id,
  appointmentId: 1,
  serviceName: "Full Grooming",
  amount,
  paymentMethod: paidDate ? "Cash" : "",
  status,
  date: paidDate || TODAY,
  paidDate,
  ...extra,
});

const PETS = [
  { id: 5, customerId: 4, name: "Mochi", species: "Dog", breed: "Poodle" },
  { id: 6, customerId: 4, name: "Kiko", species: "Cat", breed: "" },
  { id: 7, customerId: 8, name: "Rex", species: "Dog", breed: "Beagle" }, // no appointments
];
const CUSTOMERS = [
  { id: 4, firstName: "Maria", lastName: "Santos" },
  { id: 8, firstName: "Juan", lastName: "Cruz" },
  { id: 9, firstName: "Ana", lastName: "Reyes" }, // no appointments and no pets
];
const SERVICES = [
  { id: 1, name: "Full Grooming" },
  { id: 2, name: "Nail Trim" },
];

const APPOINTMENTS = [
  appt(1, TODAY, "14:00", "Pending"),
  appt(2, TODAY, "09:00", "Completed"),
  appt(3, TODAY, "11:00", "Cancelled"),
  appt(4, TODAY, "10:00", "In Progress", {
    petId: 99,
    customerId: 98,
    service: "",
  }), // pet and owner cannot be found
  appt(5, daysFromToday(2), "10:00", "Confirmed"),
  appt(6, daysFromToday(1), "16:00", "Pending"),
  appt(7, daysFromToday(1), "08:00", "Completed"), // later day but not open: not "upcoming"
  appt(8, daysFromToday(3), "09:00", "Cancelled"), // later day but cancelled: not "upcoming"
  appt(9, daysFromToday(-1), "09:00", "Completed"),
  appt(10, daysFromToday(-1), "15:00", "Cancelled"),
  appt(11, daysFromToday(-5), "09:00", "Completed", {
    serviceId: 2,
    service: "Nail Trim",
  }),
];

const TRANSACTIONS = [
  trx(1, "Paid", 800, TODAY),
  trx(
    2,
    "Paid",
    300.5,
    daysFromToday(-1) < MONTH_OFFSET(0, 1) ? TODAY : daysFromToday(-1),
  ),
  trx(3, "Pending", 450, ""),
  trx(4, "Refunded", 200, TODAY),
  trx(5, "Paid", 500, MONTH_OFFSET(2)),
  trx(6, "Paid", 1000, MONTH_OFFSET(8)), // too old for the 6-month chart, but still part of "total paid"
];

const routes = (overrides = {}) => ({
  "GET /appointments": () => ok(APPOINTMENTS),
  "GET /pets": () => ok(PETS),
  "GET /customers": () => ok(CUSTOMERS),
  "GET /transactions": () => ok(TRANSACTIONS),
  "GET /services": () => ok(SERVICES),
  ...overrides,
});

// ---- Requests ----------------------------------------------------------------------------------------------------

test("the dashboard reads exactly FIVE sources, once each, and nothing else", async () => {
  fakeBackend(routes());
  await dashboard.getDashboardData();
  assert.deepEqual(calls.sort(), [
    "GET /appointments",
    "GET /customers",
    "GET /pets",
    "GET /services",
    "GET /transactions",
  ]);
});

test("the five requests are sent together, before any of them has answered", async () => {
  const started = [];
  const release = [];
  const hold = (name, data) => () => {
    started.push(name);
    return new Promise((resolve) => release.push(() => resolve(ok(data))));
  };
  fakeBackend({
    "GET /appointments": hold("a", APPOINTMENTS),
    "GET /pets": hold("p", PETS),
    "GET /customers": hold("c", CUSTOMERS),
    "GET /transactions": hold("t", TRANSACTIONS),
    "GET /services": hold("s", SERVICES),
  });
  const pending = dashboard.getDashboardData();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(started.sort(), ["a", "c", "p", "s", "t"]);
  release.forEach((fn) => fn());
  await pending;
});

test("if ANY of the five requests fails, the whole dashboard fails with that ApiError (no partial page)", async () => {
  for (const route of [
    "GET /appointments",
    "GET /pets",
    "GET /customers",
    "GET /transactions",
    "GET /services",
  ]) {
    fakeBackend(
      routes({
        [route]: () => fail(500, "Something went wrong on the server."),
      }),
    );
    await assert.rejects(
      () => dashboard.getDashboardData(),
      (e) =>
        e instanceof ApiError &&
        e.status === 500 &&
        e.message === "Something went wrong on the server.",
      route,
    );
  }
});

test("when the server cannot be reached the dashboard fails with status 0", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    () => dashboard.getDashboardData(),
    (e) => e instanceof ApiError && e.status === 0,
  );
});

// ---- The join and the lists --------------------------------------------------------------------------------------

test("each appointment gets pet, breed, species and owner from the lists, and keeps its own fields", async () => {
  fakeBackend(routes());
  const { schedule } = await dashboard.getDashboardData();
  const row = schedule.find((a) => a.id === 2);
  assert.equal(row.pet, "Mochi");
  assert.equal(row.breed, "Poodle");
  assert.equal(row.species, "Dog");
  assert.equal(row.customer, "Maria Santos");
  assert.equal(row.service, "Full Grooming");
  assert.equal(row.status, "Completed");
  assert.equal(row.petId, 5);
});

test("fallbacks: an unknown pet is 'Pet #id', an unknown owner is 'Unknown owner', a missing service name is 'Unknown'", async () => {
  fakeBackend(routes());
  const { schedule } = await dashboard.getDashboardData();
  const row = schedule.find((a) => a.id === 4);
  assert.equal(row.pet, "Pet #99");
  assert.equal(row.customer, "Unknown owner");
  assert.equal(row.breed, "");
  assert.equal(row.species, "");
  assert.equal(row.service, "Unknown");
});

test("the join gives the SAME names as the Appointments page service (getAppointmentList) on the same data", async () => {
  fakeBackend(routes());
  const mine = await dashboard.getDashboardData();
  const all = [...mine.schedule, ...mine.upcoming, ...mine.recent];
  fakeBackend(routes());
  const verified = await getAppointmentList({
    role: "admin",
    customerId: null,
  });
  assert.ok(all.length > 0);
  for (const row of all) {
    const other = verified.find((a) => a.id === row.id);
    for (const field of [
      "pet",
      "breed",
      "species",
      "customer",
      "service",
      "status",
      "date",
      "time",
      "petId",
      "customerId",
      "serviceId",
    ]) {
      assert.equal(row[field], other[field], `appointment ${row.id} ${field}`);
    }
  }
});

test("today's schedule: only today, earliest time first, cancelled ones still listed", async () => {
  fakeBackend(routes());
  const { schedule } = await dashboard.getDashboardData();
  assert.deepEqual(
    schedule.map((a) => a.id),
    [2, 4, 3, 1],
  ); // 09:00, 10:00, 11:00, 14:00
});

test("upcoming: later days only, still open (not Completed or Cancelled), soonest first", async () => {
  fakeBackend(routes());
  const { upcoming } = await dashboard.getDashboardData();
  assert.deepEqual(
    upcoming.map((a) => a.id),
    [6, 5],
  );
});

test("upcoming and recent show at most 5 rows", async () => {
  const many = Array.from({ length: 9 }, (_, i) =>
    appt(100 + i, daysFromToday(2 + i), "09:00", "Pending"),
  );
  const old = Array.from({ length: 9 }, (_, i) =>
    appt(200 + i, daysFromToday(-2 - i), "09:00", "Completed"),
  );
  fakeBackend(routes({ "GET /appointments": () => ok([...many, ...old]) }));
  const data = await dashboard.getDashboardData();
  assert.deepEqual(
    data.upcoming.map((a) => a.id),
    [100, 101, 102, 103, 104],
  );
  assert.deepEqual(
    data.recent.map((a) => a.id),
    [200, 201, 202, 203, 204],
  );
});

test("recent: days before today, any status, newest first", async () => {
  fakeBackend(routes());
  const { recent } = await dashboard.getDashboardData();
  assert.deepEqual(
    recent.map((a) => a.id),
    [10, 9, 11],
  );
});

// ---- The numbers on the cards ------------------------------------------------------------------------------------

test("appointment cards: today (cancelled not counted), cancelled today, pending, completed today", async () => {
  fakeBackend(routes());
  const { stats } = await dashboard.getDashboardData();
  assert.equal(stats.todayAppointments, 3); // 4 today, 1 cancelled
  assert.equal(stats.todayCancelled, 1);
  assert.equal(stats.pendingAppointments, 2); // appointment 1 (today) and 6 (tomorrow): every day counts
  assert.equal(stats.completedToday, 1);
});

test("customer and pet cards count the WHOLE lists, including customers and pets with no appointments", async () => {
  fakeBackend(routes());
  const { stats } = await dashboard.getDashboardData();
  assert.equal(stats.totalCustomers, 3);
  assert.equal(stats.totalPets, 3);
});

test("revenue cards: Paid only. Pending and Refunded are not counted; today's revenue is what was paid today", async () => {
  fakeBackend(
    routes({
      "GET /transactions": () =>
        ok([
          trx(1, "Paid", 800, TODAY),
          trx(2, "Pending", 450, ""),
          trx(3, "Refunded", 200, TODAY),
          trx(4, "Paid", 500, MONTH_OFFSET(2)),
        ]),
    }),
  );
  const { stats } = await dashboard.getDashboardData();
  assert.equal(stats.todayRevenue, 800);
  assert.equal(stats.totalRevenue, 1300);
});

test("revenue is never taken from appointment prices", async () => {
  fakeBackend(routes({ "GET /transactions": () => ok([]) }));
  const { stats, hasRevenue } = await dashboard.getDashboardData();
  assert.equal(stats.todayRevenue, 0);
  assert.equal(stats.totalRevenue, 0);
  assert.equal(hasRevenue, false);
});

test("a Completed appointment that is not paid yet is counted as completed but adds no revenue", async () => {
  fakeBackend(
    routes({
      "GET /appointments": () => ok([appt(1, TODAY, "09:00", "Completed")]),
      "GET /transactions": () => ok([trx(1, "Pending", 800, "")]),
    }),
  );
  const { stats } = await dashboard.getDashboardData();
  assert.equal(stats.completedToday, 1);
  assert.equal(stats.totalRevenue, 0);
  assert.equal(stats.todayRevenue, 0);
});

test("the dashboard's total revenue equals the Transactions page's revenue figure on the same data", async () => {
  fakeBackend(routes());
  const { stats } = await dashboard.getDashboardData();
  assert.equal(
    stats.totalRevenue,
    getTransactionSummary(TRANSACTIONS).totalRevenue,
  );
});

// ---- The charts --------------------------------------------------------------------------------------------------

test("monthly revenue: 6 bars with short month names, Paid only, by the month they were paid; older payments are left out", async () => {
  fakeBackend(routes());
  const { monthlyRevenue, hasRevenue } = await dashboard.getDashboardData();
  assert.equal(monthlyRevenue.length, 6);
  assert.ok(monthlyRevenue.every((bar) => /^[A-Z][a-z]{2}$/.test(bar.month)));
  const sum = monthlyRevenue.reduce((total, bar) => total + bar.revenue, 0);
  // inside the 6 months: 800 + 300.5 + 500 (the 1000 paid 8 months ago, the pending 450 and the refunded 200 are not)
  assert.equal(sum, 1600.5);
  assert.equal(hasRevenue, true);
});

test("the Dashboard charts and the Analytics page use the same numbers for the same range", async () => {
  fakeBackend(routes());
  const data = await dashboard.getDashboardData();
  const now = new Date();
  const start = toISODate(new Date(now.getFullYear(), now.getMonth() - 5, 1));
  const range = resolveDateRange({
    preset: "custom",
    start,
    end: toISODate(now),
  }).range;
  fakeBackend(routes());
  const analytics = await getAnalytics(range);
  assert.deepEqual(
    data.monthlyRevenue.map((b) => b.revenue),
    analytics.revenueTrend.map((b) => b.value),
  );
  assert.deepEqual(
    data.popularServices,
    analytics.popularServices
      .slice(0, 5)
      .map((s) => ({ name: s.name, count: s.value })),
  );
  assert.equal(data.hasRevenue, analytics.has.revenue);
  assert.equal(data.hasPopularServices, analytics.has.popularServices);
});

test("popular services: non-cancelled appointments by service (current name), at most 5 bars, in the chart's shape", async () => {
  fakeBackend(routes());
  const { popularServices, hasPopularServices } =
    await dashboard.getDashboardData();
  assert.equal(hasPopularServices, true);
  // The chart covers the last 6 months up to TODAY, so the future appointments are not in it, and cancelled ones are not counted:
  // Full Grooming = appointments 1, 2, 4 (today) and 9 (yesterday); Nail Trim = appointment 11. (3 and 10 are cancelled.)
  assert.deepEqual(popularServices, [
    { name: "Full Grooming", count: 4 },
    { name: "Nail Trim", count: 1 },
  ]);
});

test("an empty system gives zeros, empty lists and the empty-chart flags", async () => {
  fakeBackend({
    "GET /appointments": () => ok([]),
    "GET /pets": () => ok([]),
    "GET /customers": () => ok([]),
    "GET /transactions": () => ok([]),
    "GET /services": () => ok([]),
  });
  const data = await dashboard.getDashboardData();
  assert.deepEqual(data.stats, {
    todayAppointments: 0,
    todayCancelled: 0,
    pendingAppointments: 0,
    completedToday: 0,
    totalCustomers: 0,
    totalPets: 0,
    todayRevenue: 0,
    totalRevenue: 0,
  });
  assert.deepEqual([data.schedule, data.upcoming, data.recent], [[], [], []]);
  assert.equal(data.monthlyRevenue.length, 6);
  assert.equal(data.hasRevenue, false);
  assert.equal(data.hasPopularServices, false);
});

// ---- Imports and scope -------------------------------------------------------------------------------------------

test("the service uses the real API data layer and the shared revenue rules, and no mock files", () => {
  const source = readFileSync(
    new URL("../src/business/services/dashboardService.js", import.meta.url),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  const imports = source.match(/^import[^;]*;/gm) || [];
  for (const expected of [
    "appointmentApiRepository",
    "petApiRepository",
    "customerApiRepository",
    "serviceApiRepository",
    "transactionApiService",
    "analyticsService",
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

test("the service exports only getDashboardData", () => {
  assert.deepEqual(Object.keys(dashboard), ["getDashboardData"]);
});
