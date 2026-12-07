// OFFLINE self-tests for e3/helpers/fixtures.js (the deterministic, tagged fixture plan). No MySQL, no files, no password.
// The fixtures are only ever "inserted" into a FAKE connection here.
// Run:  node --test e3/fixtures.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createRunContext,
  createDateWindow,
  looksLikeE3Text,
  textBelongsToRun,
  emailBelongsToRun,
} from "./helpers/runContext.js";
import {
  buildFixturePlan,
  createFixtures,
  describeFixturePlan,
  PLACEHOLDER_PASSWORD_HASH,
} from "./helpers/fixtures.js";
import { createCommittedDb, runRolledBack, E3DbError } from "./helpers/e3Db.js";

const makeRun = (hex, when = "2026-12-01T00:00:00Z") =>
  createRunContext({ now: new Date(when), random: () => hex });
const run = makeRun("a1b2c3");
const otherRun = makeRun("ffffff");

// A fake connection that hands out ids and records the INSERT parameters by table.
function fakeConnection() {
  const sent = [];
  const rows = {};
  let nextId = 500;
  return {
    sent,
    rows,
    async query(sql, params = []) {
      sent.push({ sql, params });
      const insert =
        /^INSERT INTO `petcare_test`\.`(\w+)` \((.+?)\) VALUES/.exec(sql);
      if (insert) {
        const columns = insert[2].split(", ").map((c) => c.replace(/`/g, ""));
        const id = nextId++;
        (rows[insert[1]] ??= []).push({
          id,
          ...Object.fromEntries(columns.map((c, i) => [c, params[i]])),
        });
        return [{ insertId: id }];
      }
      if (/^SELECT COUNT/.test(sql)) return [[{ leftover: 0 }]];
      return [[]];
    },
  };
}

// ---- the plan ----

test("the plan has 10 rows in a safe order: 4 users, 2 customers, 2 pets, 1 service, 1 appointment", () => {
  const plan = buildFixturePlan(run);
  assert.equal(plan.length, 10);
  assert.deepEqual(describeFixturePlan(plan), {
    users: 4,
    customers: 2,
    pets: 2,
    services: 1,
    appointments: 1,
  });
  assert.deepEqual(
    plan.map((p) => p.key),
    [
      "admin",
      "staff",
      "owner-a",
      "owner-b",
      "customer-a",
      "customer-b",
      "pet-a",
      "pet-b",
      "service",
      "appointment-a",
    ],
  );
  assert.equal(new Set(plan.map((p) => p.key)).size, plan.length);
  // every { ref } points to a row EARLIER in the list
  const seen = new Set();
  for (const item of plan) {
    for (const value of Object.values(item.values))
      if (value !== null && typeof value === "object")
        assert.equal(seen.has(value.ref), true, `${item.key} -> ${value.ref}`);
    seen.add(item.key);
  }
});

test("the plan is DETERMINISTIC: the same run gives exactly the same rows; another run gives different tags", () => {
  const a = JSON.stringify(buildFixturePlan(run));
  assert.equal(a, JSON.stringify(buildFixturePlan(makeRun("a1b2c3"))));
  assert.notEqual(a, JSON.stringify(buildFixturePlan(otherRun)));
  assert.notEqual(
    a,
    JSON.stringify(buildFixturePlan(makeRun("a1b2c3", "2026-12-02T00:00:00Z"))),
  );
});

test("every identifying value carries the run's tag, and everything is obviously fake", () => {
  const plan = buildFixturePlan(run);
  for (const { table, values } of plan) {
    if (table === "users") {
      assert.equal(emailBelongsToRun(run, values.email), true);
      assert.equal(textBelongsToRun(run, values.full_name), true);
    }
    if (table === "customers") {
      assert.equal(emailBelongsToRun(run, values.email), true);
      assert.equal(textBelongsToRun(run, values.first_name), true);
    }
    if (table === "pets" || table === "services")
      assert.equal(textBelongsToRun(run, values.name), true);
    if (table === "appointments")
      assert.equal(textBelongsToRun(run, values.notes), true);
    for (const [column, value] of Object.entries(values)) {
      if (typeof value === "string" && value.includes("@"))
        assert.match(value, /@e3\.invalid$/, `${table}.${column}`);
    }
  }
  const texts = plan
    .flatMap((p) => Object.values(p.values))
    .filter((v) => typeof v === "string");
  assert.ok(texts.some((t) => looksLikeE3Text(t)));
  assert.equal(
    plan.find((p) => p.table === "customers").values.contact_number,
    "0000000000",
  );
});

test("every fixture row can be told apart: names, e-mails and notes are unique within the plan where they identify a person, pet or service", () => {
  const plan = buildFixturePlan(run);
  for (const [table, column] of [
    ["users", "email"],
    ["users", "full_name"],
    ["customers", "email"],
    ["customers", "first_name"],
    ["pets", "name"],
  ]) {
    const values = plan
      .filter((p) => p.table === table)
      .map((p) => p.values[column]);
    assert.equal(new Set(values).size, values.length, `${table}.${column}`);
  }
});

test("tagged names fit the cautious 50 character limit used until the real column sizes are reviewed", () => {
  for (const { values } of buildFixturePlan(run)) {
    for (const column of ["name", "full_name", "first_name"])
      if (values[column] !== undefined)
        assert.equal(values[column].length <= 50, true, values[column]);
  }
});

test("the password hash is a placeholder that nobody can log in with, unless a later batch passes its own", () => {
  const users = buildFixturePlan(run).filter((p) => p.table === "users");
  for (const u of users) {
    assert.equal(u.values.password_hash, PLACEHOLDER_PASSWORD_HASH);
    assert.doesNotMatch(u.values.password_hash, /^\$2[aby]\$/); // not a bcrypt hash
  }
  assert.equal(
    buildFixturePlan(run, { passwordHash: "custom" }).find(
      (p) => p.table === "users",
    ).values.password_hash,
    "custom",
  );
});

test("the appointment is inside the run's far-future window, and the two owners are different people", () => {
  const window = createDateWindow(run);
  const plan = buildFixturePlan(run);
  const appointment = plan.find((p) => p.table === "appointments").values;
  assert.equal(appointment.appointment_date, window.dateAt(0));
  assert.match(appointment.appointment_date, /^209\d-/);
  assert.equal(appointment.status, "Pending");
  const pets = plan.filter((p) => p.table === "pets");
  assert.notEqual(
    pets[0].values.customer_id.ref,
    pets[1].values.customer_id.ref,
  );
  assert.deepEqual(
    [appointment.pet_id.ref, appointment.customer_id.ref],
    ["pet-a", "customer-a"],
  ); // a pet that belongs to that customer
  assert.equal(
    plan.find((p) => p.key === "pet-a").values.customer_id.ref,
    "customer-a",
  );
});

// ---- creating them (only into a fake connection) ----

test("createFixtures inserts the 10 rows through a rolled-back handle, links them by the real new ids, and the rollback is confirmed", async () => {
  const connection = fakeConnection();
  let ids;
  await runRolledBack({ connection, run }, async (db) => {
    ids = await createFixtures(db, buildFixturePlan(run));
  });
  assert.equal(Object.keys(ids).length, 10);
  assert.equal(
    connection.sent.filter((s) => s.sql.startsWith("INSERT")).length,
    10,
  );
  assert.equal(connection.sent[0].sql, "START TRANSACTION");
  assert.equal(
    connection.sent.some((s) => s.sql === "ROLLBACK"),
    true,
  );
  assert.equal(
    connection.sent.some((s) => /COMMIT/.test(s.sql)),
    false,
  );

  const byId = (table, id) => connection.rows[table].find((r) => r.id === id);
  const appointment = byId("appointments", ids["appointment-a"]);
  assert.equal(appointment.pet_id, ids["pet-a"]);
  assert.equal(appointment.customer_id, ids["customer-a"]);
  assert.equal(appointment.service_id, ids.service);
  assert.equal(byId("pets", ids["pet-a"]).customer_id, ids["customer-a"]);
  assert.equal(byId("pets", ids["pet-b"]).customer_id, ids["customer-b"]);
  assert.equal(byId("customers", ids["customer-a"]).user_id, ids["owner-a"]);
  assert.notEqual(ids["customer-a"], ids["customer-b"]);
});

test("createFixtures works through the committed handle too, and never sends a transaction statement itself", async () => {
  const connection = fakeConnection();
  const db = createCommittedDb({ connection, run });
  await createFixtures(db, buildFixturePlan(run));
  assert.equal(connection.sent.length, 10);
  assert.equal(
    connection.sent.every((s) =>
      s.sql.startsWith("INSERT INTO `petcare_test`.`"),
    ),
    true,
  );
});

test("a plan built for ANOTHER run is refused by the handle (tags do not match), and nothing is inserted", async () => {
  const connection = fakeConnection();
  const db = createCommittedDb({ connection, run });
  await assert.rejects(
    createFixtures(db, buildFixturePlan(otherRun)),
    (error) => error instanceof E3DbError && /tag/.test(error.message),
  );
  assert.equal(connection.sent.length, 0);
});

test("a plan whose pointer cannot be resolved stops before inserting that row", async () => {
  const connection = fakeConnection();
  const db = createCommittedDb({ connection, run });
  const plan = buildFixturePlan(run);
  const broken = [plan[6], ...plan]; // a pet before its customer
  await assert.rejects(createFixtures(db, broken), /has not been inserted yet/);
  assert.equal(connection.sent.length, 0);
});

test("createFixtures only ever calls db.insert (it cannot update, delete or run raw SQL)", async () => {
  const calls = [];
  const db = {
    async insert(table, values) {
      calls.push(table);
      return calls.length;
    },
  };
  await createFixtures(db, buildFixturePlan(run));
  assert.equal(calls.length, 10);
  const proxy = new Proxy(
    {},
    {
      get: (_, name) =>
        name === "insert"
          ? db.insert
          : assert.fail(`createFixtures touched db.${String(name)}`),
    },
  );
  await createFixtures(proxy, buildFixturePlan(run));
});
