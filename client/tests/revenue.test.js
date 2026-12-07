// Tests the shared revenue rules (business/utils/revenue.js): the ONE definition of revenue used by the Dashboard and Analytics.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as revenue from "../src/business/utils/revenue.js";

const trx = (id, status, amount, paidDate = "", extra = {}) => ({
  id,
  status,
  amount,
  paidDate,
  paymentMethod: paidDate ? "Cash" : "",
  ...extra,
});
const MIXED = [
  trx(1, "Paid", 800, "2026-11-30"),
  trx(2, "Pending", 450),
  trx(3, "Refunded", 200, "2026-11-20"),
  trx(4, "Paid", 300.5, "2026-11-02"),
];

test("only a Paid transaction is revenue", () => {
  assert.equal(revenue.isRevenue(trx(1, "Paid", 1, "2026-11-01")), true);
  for (const status of ["Pending", "Refunded", "", "paid", undefined])
    assert.equal(revenue.isRevenue(trx(1, status, 1)), false, String(status));
});

test("getRevenueTransactions keeps Paid only, in the same order", () => {
  assert.deepEqual(
    revenue.getRevenueTransactions(MIXED).map((t) => t.id),
    [1, 4],
  );
  assert.deepEqual(revenue.getRevenueTransactions([]), []);
});

test("sumRevenue: Pending and Refunded are NOT revenue", () => {
  assert.equal(revenue.sumRevenue(MIXED), 1100.5);
  assert.equal(
    revenue.sumRevenue([
      trx(2, "Pending", 450),
      trx(3, "Refunded", 200, "2026-11-20"),
    ]),
    0,
  );
  assert.equal(revenue.sumRevenue([]), 0);
});

test("a refunded transaction that was paid earlier is not revenue (it keeps its paid date, but not its status)", () => {
  const refunded = trx(3, "Refunded", 200, "2026-11-30");
  assert.equal(revenue.sumRevenue([refunded]), 0);
  assert.equal(revenue.revenueOnDate([refunded], "2026-11-30"), 0);
  assert.deepEqual(
    revenue.getRevenueBetween([refunded], "2026-11-01", "2026-11-30"),
    [],
  );
});

test("revenueOnDate counts Paid transactions paid on exactly that day", () => {
  assert.equal(revenue.revenueOnDate(MIXED, "2026-11-30"), 800);
  assert.equal(revenue.revenueOnDate(MIXED, "2026-11-02"), 300.5);
  assert.equal(revenue.revenueOnDate(MIXED, "2026-11-29"), 0);
  assert.equal(revenue.revenueOnDate(MIXED, "2026-11-20"), 0); // that one is Refunded
});

test("getRevenueBetween uses the PAID date and includes both end days; a Pending one with no paid date never matches", () => {
  const ids = (start, end) =>
    revenue.getRevenueBetween(MIXED, start, end).map((t) => t.id);
  assert.deepEqual(ids("2026-11-02", "2026-11-30"), [1, 4]);
  assert.deepEqual(ids("2026-11-03", "2026-11-30"), [1]);
  assert.deepEqual(ids("2026-11-02", "2026-11-29"), [4]);
  assert.deepEqual(ids("2026-12-01", "2026-12-31"), []);
  assert.deepEqual(
    revenue.getRevenueBetween(
      [trx(2, "Paid", 1, "")],
      "2026-01-01",
      "2026-12-31",
    ),
    [],
  ); // no paid date: never inside a range
});

test("the appointment or transaction date is not used: only paidDate decides the day", () => {
  const t = trx(1, "Paid", 500, "2026-11-30", { date: "2026-10-01" });
  assert.equal(revenue.revenueOnDate([t], "2026-11-30"), 500);
  assert.equal(revenue.revenueOnDate([t], "2026-10-01"), 0);
});

test("money is rounded to 2 decimals (no 0.30000000000000004)", () => {
  assert.equal(revenue.roundMoney(0.1 + 0.2), 0.3);
  assert.equal(
    revenue.sumRevenue([
      trx(1, "Paid", 0.1, "2026-11-01"),
      trx(2, "Paid", 0.2, "2026-11-01"),
    ]),
    0.3,
  );
  assert.equal(
    revenue.sumAmounts([{ amount: 1.005 }, { amount: 1.005 }]),
    2.01,
  );
  assert.equal(revenue.roundMoney(450), 450);
  assert.equal(revenue.roundMoney(0), 0);
});

test("sumAmounts adds ANY list (callers pass a list that is already revenue)", () => {
  assert.equal(revenue.sumAmounts([{ amount: 100 }, { amount: 250 }]), 350);
  assert.equal(revenue.sumAmounts([]), 0);
});

test("the file has exactly these exports and imports nothing (pure rules, no data layer)", () => {
  assert.deepEqual(Object.keys(revenue).sort(), [
    "getRevenueBetween",
    "getRevenueTransactions",
    "isRevenue",
    "revenueOnDate",
    "roundMoney",
    "sumAmounts",
    "sumRevenue",
  ]);
  const source = readFileSync(
    new URL("../src/business/utils/revenue.js", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  assert.doesNotMatch(
    source
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n"),
    /^import /m,
  );
});
