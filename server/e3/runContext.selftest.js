// OFFLINE self-tests for e3/helpers/runContext.js. They use no MySQL, no files and no password.
// Run:  node --test e3/runContext.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RUN_ID_PATTERN,
  TAG_PATTERN,
  MANIFEST_TABLES,
  createRunContext,
  taggedName,
  taggedEmail,
  taggedNote,
  textBelongsToRun,
  emailBelongsToRun,
  looksLikeE3Text,
  createDateWindow,
  createManifest,
} from "./helpers/runContext.js";

const NOW = new Date("2026-12-01T00:28:00.000Z");
const run = createRunContext({ now: NOW, random: () => "a1b2c3" });
const other = createRunContext({ now: NOW, random: () => "ffffff" });

// ---- the run ----

test("a run id is e3r-<UTC time>-<6 hex> and the tag is its upper-case twin", () => {
  assert.equal(run.runId, "e3r-20261201002800-a1b2c3");
  assert.equal(run.tag, "E3R-20261201002800-A1B2C3");
  assert.match(run.runId, RUN_ID_PATTERN);
});

test("the run context cannot be changed", () => {
  assert.equal(Object.isFrozen(run), true);
  assert.throws(() => {
    "use strict";
    run.runId = "x";
  }, TypeError);
});

test("the time part uses UTC, so it does not depend on the computer's time zone", () => {
  const a = createRunContext({
    now: new Date("2026-12-01T23:59:59.999Z"),
    random: () => "000000",
  });
  assert.equal(a.runId, "e3r-20261201235959-000000");
});

test("a bad date or bad random text is refused", () => {
  assert.throws(
    () => createRunContext({ now: new Date("nope"), random: () => "a1b2c3" }),
    /valid Date/,
  );
  assert.throws(
    () => createRunContext({ now: "2026-12-01", random: () => "a1b2c3" }),
    /valid Date/,
  );
  for (const bad of [
    "A1B2C3",
    "a1b2c",
    "a1b2c3d",
    "g1b2c3",
    "",
    undefined,
    123456,
  ]) {
    assert.throws(
      () => createRunContext({ now: NOW, random: () => bad }),
      /6 lowercase hex/,
      String(bad),
    );
  }
});

test("two default runs get different ids", () => {
  const ids = new Set(
    Array.from({ length: 25 }, () => createRunContext().runId),
  );
  assert.ok(ids.size > 20);
  for (const id of ids) assert.match(id, RUN_ID_PATTERN);
});

test("a forged or half-made run context is refused everywhere", () => {
  const forged = { runId: "e3r-20261201002800-a1b2c3", tag: "E3R-OTHER" };
  assert.throws(() => taggedName(forged, "Pet"), /inconsistent/);
  assert.throws(
    () => taggedEmail({ runId: "bad", tag: "bad" }, "admin"),
    /run context/,
  );
  assert.throws(() => createManifest(null), /run context/);
  assert.throws(() => createDateWindow(undefined), /run context/);
  assert.throws(() => textBelongsToRun({}, "x"), /run context/);
});

// ---- tagged text ----

test("names, e-mails and notes carry the tag", () => {
  assert.equal(taggedName(run, "Pet One"), "E3R-20261201002800-A1B2C3 Pet One");
  assert.equal(
    taggedEmail(run, "admin"),
    "e3r-20261201002800-a1b2c3-admin@e3.invalid",
  );
  assert.equal(taggedNote(run), "E3R-20261201002800-A1B2C3");
  assert.equal(
    taggedNote(run, "Booking 1"),
    "E3R-20261201002800-A1B2C3 Booking 1",
  );
});

test("a label with odd characters, quotes or SQL is refused", () => {
  for (const bad of [
    "",
    " Pet",
    "Pet'; DROP",
    'Pet"',
    "Pet\nTwo",
    "Pet%",
    "x".repeat(31),
    null,
    5,
  ]) {
    assert.throws(() => taggedName(run, bad), /label/, String(bad));
  }
  for (const bad of ["Admin", "a_b", "", "a@b", "x".repeat(21), "-a"]) {
    assert.throws(() => taggedEmail(run, bad), /label/, String(bad));
  }
});

test("a tagged text that is longer than the limit is refused, not cut", () => {
  assert.throws(
    () => taggedName(run, "x".repeat(29)),
    /more than the limit of 50/,
  );
  assert.equal(taggedName(run, "x".repeat(29), { maxLength: 100 }).length, 55);
});

test("textBelongsToRun accepts only THIS run's tag at the start", () => {
  const mine = taggedName(run, "Pet One");
  assert.equal(textBelongsToRun(run, mine), true);
  assert.equal(textBelongsToRun(run, run.tag), true);
  assert.equal(textBelongsToRun(other, mine), false); // another run's text
  assert.equal(textBelongsToRun(run, `x ${mine}`), false); // the tag must be at the start
  assert.equal(textBelongsToRun(run, `${run.tag}X`), false); // no look-alike
  assert.equal(textBelongsToRun(run, "Buddy"), false); // a normal record
  assert.equal(textBelongsToRun(run, null), false);
  assert.equal(textBelongsToRun(run, 42), false);
});

test("emailBelongsToRun accepts only THIS run's addresses", () => {
  const mine = taggedEmail(run, "customer-1");
  assert.equal(emailBelongsToRun(run, mine), true);
  assert.equal(emailBelongsToRun(other, mine), false);
  assert.equal(emailBelongsToRun(run, "maria@example.com"), false);
  assert.equal(emailBelongsToRun(run, `${run.runId}-x@example.com`), false);
  assert.equal(emailBelongsToRun(run, undefined), false);
});

test("looksLikeE3Text recognises the tag of any run, and nothing else", () => {
  assert.equal(looksLikeE3Text(taggedName(run, "Pet")), true);
  assert.equal(looksLikeE3Text(taggedName(other, "Pet")), true);
  assert.equal(looksLikeE3Text("E3R-1234 Pet"), false);
  assert.equal(looksLikeE3Text("e3r-20261201002800-a1b2c3 Pet"), false); // the tag is upper case
  assert.equal(looksLikeE3Text("Buddy"), false);
  assert.equal(looksLikeE3Text(null), false);
  assert.match("E3R-20261201002800-A1B2C3", TAG_PATTERN);
});

// ---- the date window ----

test("the date window is in 2090-2099, real dates, and inside one month", () => {
  const hexes = [
    "000000",
    "ffffff",
    "a1b2c3",
    "123456",
    "0f0f0f",
    "abcdef",
    "00ff00",
    "fedcba",
  ];
  for (const hex of hexes) {
    const r = createRunContext({ now: NOW, random: () => hex });
    const w = createDateWindow(r, { spanDays: 10 });
    for (const date of [w.startDate, w.endDate])
      assert.match(date, /^209\d-\d\d-\d\d$/, `${hex} ${date}`);
    // the days just before and after may fall in a neighbouring year (for example 2089-12-31): that is a correct date
    for (const date of [
      w.clashCheckFrom,
      w.startDate,
      w.endDate,
      w.clashCheckTo,
    ]) {
      assert.match(date, /^(2089|209\d|2100)-\d\d-\d\d$/, `${hex} ${date}`);
      assert.equal(
        new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10),
        date,
        `${hex} is a real date`,
      );
    }
    assert.equal(
      w.startDate.slice(0, 7),
      w.endDate.slice(0, 7),
      `${hex}: one month`,
    );
    assert.ok(w.clashCheckFrom < w.startDate && w.endDate < w.clashCheckTo);
  }
});

test("the date window is the same for the same run and spans the right number of days", () => {
  const a = createDateWindow(run, { spanDays: 7 });
  const b = createDateWindow(run, { spanDays: 7 });
  assert.equal(a.startDate, b.startDate);
  assert.equal(a.dateAt(0), a.startDate);
  assert.equal(a.dateAt(7), a.endDate);
  const days = (x, y) =>
    (Date.parse(`${y}T00:00:00Z`) - Date.parse(`${x}T00:00:00Z`)) / 86400000;
  assert.equal(days(a.startDate, a.endDate), 7);
  assert.equal(days(a.clashCheckFrom, a.startDate), 1);
  assert.equal(days(a.endDate, a.clashCheckTo), 1);
});

test("a day offset or span outside the window is refused", () => {
  const w = createDateWindow(run, { spanDays: 3 });
  for (const bad of [-1, 4, 1.5, "1", undefined])
    assert.throws(() => w.dateAt(bad), /offset/, String(bad));
  for (const bad of [-1, 11, 2.5, "3"])
    assert.throws(
      () => createDateWindow(run, { spanDays: bad }),
      /spanDays/,
      String(bad),
    );
});

// ---- the manifest ----

test("the manifest lists only the six known tables", () => {
  assert.deepEqual(
    [...MANIFEST_TABLES],
    ["users", "customers", "pets", "services", "appointments", "transactions"],
  );
  const manifest = createManifest(run);
  for (const bad of ["petcare", "mysql", "appointments; DROP", "", undefined]) {
    assert.throws(() => manifest.record(bad, 1), /not a table/, String(bad));
  }
});

test("the manifest records exact ids, once each", () => {
  const manifest = createManifest(run);
  manifest.record("pets", 7);
  manifest.record("pets", 9);
  manifest.record("customers", 3);
  assert.deepEqual(manifest.ids("pets"), [7, 9]);
  assert.equal(manifest.has("pets", 7), true);
  assert.equal(manifest.has("pets", 8), false);
  assert.equal(manifest.has("customers", 7), false); // another table
  assert.deepEqual(manifest.counts(), {
    users: 0,
    customers: 1,
    pets: 2,
    services: 0,
    appointments: 0,
    transactions: 0,
  });
  assert.throws(() => manifest.record("pets", 7), /already in the manifest/);
});

test("the manifest refuses ids that are not positive whole numbers", () => {
  const manifest = createManifest(run);
  for (const bad of [
    0,
    -1,
    1.5,
    "7",
    null,
    undefined,
    NaN,
    Infinity,
    2 ** 60,
  ]) {
    assert.throws(
      () => manifest.record("pets", bad),
      /positive whole number/,
      String(bad),
    );
  }
  assert.deepEqual(manifest.ids("pets"), []);
});

test("the manifest hands out copies and a JSON form with the run id", () => {
  const manifest = createManifest(run);
  manifest.record("appointments", 5);
  manifest.ids("appointments").push(99); // changing the copy changes nothing
  manifest.toJSON().tables.appointments.push(98);
  assert.deepEqual(manifest.ids("appointments"), [5]);
  assert.equal(manifest.runId, run.runId);
  assert.deepEqual(JSON.parse(JSON.stringify(manifest)), {
    runId: run.runId,
    tables: {
      users: [],
      customers: [],
      pets: [],
      services: [],
      appointments: [5],
      transactions: [],
    },
  });
});

test("two manifests do not share their lists", () => {
  const a = createManifest(run);
  const b = createManifest(other);
  a.record("pets", 1);
  assert.deepEqual(b.ids("pets"), []);
});
