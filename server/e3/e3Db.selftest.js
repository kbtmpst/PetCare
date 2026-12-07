// OFFLINE self-tests for e3/helpers/e3Db.js (the guarded database handle and the rollback-only scope).
// The "database" is a FAKE object that records every statement. No MySQL, no files, no password.
// (This file mentions words like DELETE and COMMIT only as test data, to prove they are refused.)
// Run:  node --test e3/e3Db.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunContext, createDateWindow, taggedName, taggedEmail, taggedNote } from "./helpers/runContext.js";
import { E3DbError, START_TRANSACTION_SQL, END_TRANSACTION_SQL, checkInsert, createCommittedDb, runRolledBack } from "./helpers/e3Db.js";
import { createRegistry, runTests } from "./helpers/e3Test.js";
import { createManifest } from "./helpers/runContext.js";

const run = createRunContext({ now: new Date("2026-12-01T00:00:00Z"), random: () => "a1b2c3" });
const otherRun = createRunContext({ now: new Date("2026-12-01T00:00:00Z"), random: () => "ffffff" });
const window = createDateWindow(run);

// ---------------------------------------------------------------------------
// A fake MySQL connection
// ---------------------------------------------------------------------------
//   keepRows:            rows stay visible after ROLLBACK (simulates a rollback that did not really happen)
//   rollbackFailures:    how many ROLLBACK attempts fail before one works
//   failStart/failRead:  START TRANSACTION / the read-back fails
//   leftoverNaN:         the read-back answers something that is not a number
function fakeConnection({ keepRows = false, rollbackFailures = 0, failStart = false, failRead = false, leftoverNaN = false } = {}) {
  const sent = [];
  const inserted = {}; // table -> ids
  let nextId = 100;
  let failuresLeft = rollbackFailures;
  let inTransaction = false;
  let rolledBack = false;
  const connection = {
    sent,
    async query(sql, params = []) {
      sent.push({ sql, params });
      if (sql === START_TRANSACTION_SQL) {
        if (failStart) throw Object.assign(new Error("no start"), { code: "ER_LOCK_DEADLOCK" });
        inTransaction = true;
        return [[]];
      }
      if (sql === END_TRANSACTION_SQL) {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw Object.assign(new Error("rollback failed"), { code: "PROTOCOL_CONNECTION_LOST" });
        }
        inTransaction = false;
        rolledBack = true;
        return [[]];
      }
      const insert = /^INSERT INTO `petcare_test`\.`(\w+)`/.exec(sql);
      if (insert) {
        const id = nextId++;
        (inserted[insert[1]] ??= []).push(id);
        return [{ insertId: id }];
      }
      const count = /^SELECT COUNT\(\*\) AS leftover FROM `petcare_test`\.`(\w+)` WHERE id IN/.exec(sql);
      if (count) {
        if (failRead) throw Object.assign(new Error("read failed"), { code: "ECONNRESET" });
        if (leftoverNaN) return [[{ leftover: null }]];
        const visible = keepRows || !rolledBack ? (inserted[count[1]] ?? []).filter((id) => params.includes(id)).length : 0;
        return [[{ leftover: String(visible) }]];
      }
      return [[{ x: 1 }]];
    },
  };
  return connection;
}

const user = (overrides = {}) => ({ email: taggedEmail(run, "admin"), password_hash: "E3-PLACEHOLDER", role: "admin", full_name: taggedName(run, "Admin"), is_active: 1, ...overrides });
const scope = (connection, work) => runRolledBack({ connection, run, window }, work);

// ---------------------------------------------------------------------------
// The handle's surface
// ---------------------------------------------------------------------------

test("the handle offers select and insert only: no update, no delete, and commit exists only to refuse", async () => {
  await scope(fakeConnection(), async (db) => {
    assert.deepEqual(Object.keys(db).sort(), ["commit", "ids", "insert", "mode", "runId", "select", "stats"]);
    for (const name of ["update", "delete", "remove", "query", "execute", "raw", "rollback", "truncate", "end"]) assert.equal(db[name], undefined, name);
    await assert.rejects(db.commit(), (e) => e instanceof E3DbError && /COMMIT is not allowed/.test(e.message));
    assert.equal(Object.isFrozen(db), true);
  });
});

test("select: reads of fully qualified E3 tables are allowed and return the rows", async () => {
  const connection = fakeConnection();
  await scope(connection, async (db) => {
    assert.deepEqual(await db.select("SELECT COUNT(*) AS total FROM `petcare_test`.`pets` WHERE id = ?", [1]), [{ x: 1 }]);
    await db.select("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?", ["petcare_test"]);
    await db.select("SHOW GRANTS FOR CURRENT_USER()");
    assert.equal(db.stats().selects, 3);
  });
});

test("select: anything that is not a plain qualified read is refused BEFORE it reaches the connection", async () => {
  const connection = fakeConnection();
  const refused = [
    ["INSERT INTO `petcare_test`.`pets` (name) VALUES ('x')", []],
    ["UPDATE `petcare_test`.`pets` SET name = 'x' WHERE id = 1", []],
    ["DELETE FROM `petcare_test`.`pets` WHERE id = 1", []],
    ["COMMIT", []],
    ["ROLLBACK", []],
    ["START TRANSACTION", []],
    ["SELECT * FROM pets", []], // a bare table depends on the default database
    ["SELECT 1 FROM `petcare_test`.`pets` JOIN users ON 1 = 1", []],
    ["SELECT * FROM `petcare`.`pets`", []], // the development database
    ["SELECT * FROM petcare.pets", []],
    ["SELECT 1; DELETE FROM `petcare_test`.`pets`", []],
    ["SELECT id INTO @x FROM `petcare_test`.`pets`", []],
    ["SELECT 1 FROM `petcare_test`.`pets` WHERE id = ?", "1"],
    ["SELECT 1 FROM `petcare_test`.`pets` WHERE id = ?", [{ id: 1 }]],
    ["SELECT 1 FROM `petcare_test`.`pets` WHERE id = ?", [[1]]],
    ["", []],
    [null, []],
  ];
  await scope(connection, async (db) => {
    for (const [sql, params] of refused) await assert.rejects(db.select(sql, params), E3DbError, String(sql));
  });
  assert.equal(connection.sent.some((s) => /DELETE|UPDATE|INSERT|COMMIT/.test(s.sql)), false);
});

// ---------------------------------------------------------------------------
// Inserting rows
// ---------------------------------------------------------------------------

test("insert: the helper builds the SQL itself, with explicit columns, placeholders and the qualified table", async () => {
  const connection = fakeConnection();
  await scope(connection, async (db) => {
    const id = await db.insert("users", user());
    assert.equal(id, 100);
    assert.deepEqual(db.ids("users"), [100]);
  });
  const insert = connection.sent.find((s) => s.sql.startsWith("INSERT"));
  assert.equal(insert.sql, "INSERT INTO `petcare_test`.`users` (`email`, `password_hash`, `role`, `full_name`, `is_active`) VALUES (?, ?, ?, ?, ?)");
  assert.deepEqual(insert.params, [taggedEmail(run, "admin"), "E3-PLACEHOLDER", "admin", taggedName(run, "Admin"), 1]);
});

test("insert: caller-written SQL cannot be smuggled in as a table name, a column name or a value", async () => {
  const connection = fakeConnection();
  await scope(connection, async (db) => {
    for (const table of ["INSERT INTO users (x) VALUES (1)", "users; DELETE FROM users", "petcare.users", "mysql.user", "Users", "", undefined, 5]) {
      await assert.rejects(db.insert(table, user()), E3DbError, String(table));
    }
    await assert.rejects(db.insert("users", { ...user(), "email`) VALUES (1); DELETE FROM x; --": "a" }), E3DbError);
    await assert.rejects(db.insert("users", { ...user(), id: 5 }), /not a column the E3 tests may set/); // never choose the id
    await assert.rejects(db.insert("users", { ...user(), nope: 1 }), /not a column/);
    // a malicious VALUE is only ever a placeholder parameter, never part of the statement
    await db.insert("users", user({ full_name: taggedName(run, "x"), role: "admin'); DELETE FROM users; --" }));
  });
  const sql = connection.sent.filter((s) => s.sql.startsWith("INSERT")).map((s) => s.sql);
  assert.equal(sql.length, 1);
  assert.equal(/DELETE/.test(sql[0]), false);
});

test("insert: only rows that carry THIS run's tag are accepted (so fixtures cannot be mistaken for real data)", async () => {
  const connection = fakeConnection();
  const bad = [
    user({ email: "maria@example.com" }),
    user({ email: taggedEmail(otherRun, "admin") }), // another run's tag
    user({ email: `${run.runId}-admin@example.com` }),
    user({ full_name: "Maria Santos" }),
    user({ full_name: taggedName(otherRun, "Admin") }),
    user({ full_name: ` ${taggedName(run, "Admin")}` }),
    user({ full_name: undefined }),
    { password_hash: "x", role: "admin" }, // missing tagged columns
  ];
  await scope(connection, async (db) => {
    for (const row of bad) await assert.rejects(db.insert("users", row), /tag|may set/, JSON.stringify(row).slice(0, 70));
    await assert.rejects(db.insert("services", { name: "Bath", price: 5 }), /carry this run's tag/);
    await assert.rejects(db.insert("services", { name: taggedName(otherRun, "Bath") }), /carry this run's tag/);
  });
  assert.equal(connection.sent.some((s) => s.sql.startsWith("INSERT")), false);
});

test("insert: values must be plain text, numbers or null, and not absurdly long", async () => {
  await scope(fakeConnection(), async (db) => {
    for (const value of [{ a: 1 }, [1], () => 1, true, undefined, NaN, Infinity, 10n]) {
      await assert.rejects(db.insert("users", user({ is_active: value })), /must be text, a number or null/, String(value));
    }
    await assert.rejects(db.insert("users", user({ role: "x".repeat(256) })), /longer than 255/);
    await assert.rejects(db.insert("users", null), /object of column: value/);
    await assert.rejects(db.insert("users", []), /object of column: value/);
    await assert.rejects(db.insert("users", {}), /No columns/);
    await db.insert("users", user({ is_active: null }));
  });
});

test("insert: every row that points to another row must point to a row inserted in THIS scope", async () => {
  const connection = fakeConnection();
  await scope(connection, async (db) => {
    const owner = await db.insert("users", user({ role: "customer" }));
    const customer = await db.insert("customers", { user_id: owner, first_name: taggedName(run, "C"), email: taggedEmail(run, "c") });
    const pet = await db.insert("pets", { customer_id: customer, name: taggedName(run, "Pet") });
    const service = await db.insert("services", { name: taggedName(run, "Service"), price: 1 });
    const appointment = { pet_id: pet, customer_id: customer, service_id: service, appointment_date: window.dateAt(0), notes: taggedNote(run) };
    const appointmentId = await db.insert("appointments", appointment);
    await db.insert("transactions", { appointment_id: appointmentId, service_name: taggedName(run, "Service"), amount: 1 });

    // a pet that belongs to a customer from outside this scope (real data!) is refused
    await assert.rejects(db.insert("pets", { customer_id: 1, name: taggedName(run, "Pet") }), /must point to a customers row inserted in this scope/);
    await assert.rejects(db.insert("pets", { name: taggedName(run, "Pet") }), /customer_id is required/);
    await assert.rejects(db.insert("pets", { customer_id: "7", name: taggedName(run, "Pet") }), /non-number/);
    await assert.rejects(db.insert("customers", { user_id: 999, first_name: taggedName(run, "C"), email: taggedEmail(run, "c2") }), /users row inserted in this scope/);
    await assert.rejects(db.insert("appointments", { ...appointment, pet_id: 1 }), /pets row inserted in this scope/);
    await assert.rejects(db.insert("appointments", { ...appointment, service_id: undefined }), /service_id is required/);
    await assert.rejects(db.insert("transactions", { appointment_id: 1, service_name: taggedName(run, "S") }), /appointments row inserted in this scope/);
    // a customer without an owner account is allowed (user_id is optional)
    await db.insert("customers", { first_name: taggedName(run, "C"), email: taggedEmail(run, "c3") });
    assert.equal(db.stats().inserts, 7);
  });
});

test("insert: an appointment must be inside this run's reserved far-future date window", async () => {
  const manifest = createManifest(run);
  manifest.record("pets", 1);
  manifest.record("customers", 2);
  manifest.record("services", 3);
  const base = { pet_id: 1, customer_id: 2, service_id: 3, notes: taggedNote(run) };
  const check = (appointment_date) => checkInsert({ table: "appointments", values: { ...base, appointment_date }, run, window, manifest });
  assert.deepEqual(check(window.startDate), []);
  assert.deepEqual(check(window.endDate), []);
  for (const date of ["2026-12-01", "2026-12-02", "2090-13-01", "", null, undefined, 20900101, "2100-01-01", window.clashCheckFrom, window.clashCheckTo]) {
    assert.match(check(date).join(" "), /reserved window/, String(date));
  }
});

test("insert: if MySQL does not report a valid new id, the helper stops instead of guessing", async () => {
  for (const insertId of [0, -1, null, undefined, "abc", 1.5]) {
    const connection = { async query(sql) { return /^INSERT/.test(sql) ? [{ insertId }] : [[]]; } };
    await assert.rejects(scope(connection, (db) => db.insert("users", user())), /did not report a valid id/, String(insertId));
  }
});

// ---------------------------------------------------------------------------
// The rollback-only scope
// ---------------------------------------------------------------------------

test("rolled-back scope: START, the work, ROLLBACK, then a read-back of every inserted id (in that order)", async () => {
  const connection = fakeConnection();
  const result = await scope(connection, async (db) => {
    const owner = await db.insert("users", user({ role: "customer" }));
    await db.insert("customers", { user_id: owner, first_name: taggedName(run, "C"), email: taggedEmail(run, "c") });
    await db.select("SELECT COUNT(*) AS total FROM `petcare_test`.`users`");
    return "done";
  });
  assert.equal(result, "done");
  const texts = connection.sent.map((s) => s.sql.split(" (")[0].split(" WHERE")[0]);
  assert.deepEqual(texts, [
    "START TRANSACTION",
    "INSERT INTO `petcare_test`.`users`",
    "INSERT INTO `petcare_test`.`customers`",
    "SELECT COUNT(*) AS total FROM `petcare_test`.`users`",
    "ROLLBACK",
    "SELECT COUNT(*) AS leftover FROM `petcare_test`.`users`",
    "SELECT COUNT(*) AS leftover FROM `petcare_test`.`customers`",
  ]);
  assert.deepEqual(connection.sent[connection.sent.length - 2].params, [100]); // the id of the user row
});

test("rolled-back scope: nothing inserted means no read-back queries; the scope is still rolled back", async () => {
  const connection = fakeConnection();
  await scope(connection, async (db) => db.select("SELECT 1 FROM `petcare_test`.`pets`"));
  assert.deepEqual(connection.sent.map((s) => s.sql), ["START TRANSACTION", "SELECT 1 FROM `petcare_test`.`pets`", "ROLLBACK"]);
});

test("rolled-back scope: a COMMIT is never sent, in any outcome", async () => {
  const connections = [fakeConnection(), fakeConnection(), fakeConnection({ rollbackFailures: 1 }), fakeConnection({ rollbackFailures: 2 }), fakeConnection({ keepRows: true })];
  const outcomes = [
    (c) => scope(c, async (db) => { await db.insert("users", user()); }),
    (c) => scope(c, async () => { throw new Error("test failed"); }),
    (c) => scope(c, async (db) => { await db.insert("users", user()); }),
    (c) => scope(c, async () => {}),
    (c) => scope(c, async (db) => { await db.insert("users", user()); }),
  ];
  for (let i = 0; i < connections.length; i += 1) {
    await outcomes[i](connections[i]).catch(() => {});
    assert.equal(connections[i].sent.some((s) => /COMMIT/i.test(s.sql)), false, `outcome ${i}`);
  }
});

test("rolled-back scope: if the work throws, the rollback and the read-back still happen and the ORIGINAL error is rethrown", async () => {
  const connection = fakeConnection();
  const original = new Error("the test itself failed");
  await assert.rejects(
    scope(connection, async (db) => {
      await db.insert("users", user());
      throw original;
    }),
    (error) => error === original
  );
  const texts = connection.sent.map((s) => s.sql.split(" ")[0]);
  assert.deepEqual(texts, ["START", "INSERT", "ROLLBACK", "SELECT"]);
});

test("rolled-back scope: a ROLLBACK that fails once is tried again and then confirmed", async () => {
  const connection = fakeConnection({ rollbackFailures: 1 });
  await scope(connection, (db) => db.insert("users", user()));
  assert.equal(connection.sent.filter((s) => s.sql === "ROLLBACK").length, 2);
});

test("rolled-back scope FAILS CLOSED: a ROLLBACK that fails twice is a FATAL error", async () => {
  const connection = fakeConnection({ rollbackFailures: 2 });
  await assert.rejects(scope(connection, (db) => db.insert("users", user())), (error) => {
    assert.ok(error instanceof E3DbError);
    assert.equal(error.fatal, true);
    assert.match(error.message, /ROLLBACK could not be confirmed: it failed twice \(code: PROTOCOL_CONNECTION_LOST\)/);
    return true;
  });
  assert.equal(connection.sent.filter((s) => s.sql === "ROLLBACK").length, 2);
  assert.equal(connection.sent.some((s) => s.sql.startsWith("SELECT COUNT")), false); // no read-back after a failed rollback
});

test("rolled-back scope FAILS CLOSED: rows still visible after the rollback is a FATAL error naming the table", async () => {
  const connection = fakeConnection({ keepRows: true });
  await assert.rejects(scope(connection, (db) => db.insert("users", user())), (error) => {
    assert.equal(error.fatal, true);
    assert.match(error.message, /1 row\(s\) of users from this scope are still visible/);
    return true;
  });
});

test("rolled-back scope FAILS CLOSED: an unreadable or failing read-back is a FATAL error", async () => {
  for (const options of [{ leftoverNaN: true }, { failRead: true }]) {
    await assert.rejects(scope(fakeConnection(options), (db) => db.insert("users", user())), (error) => {
      assert.equal(error.fatal, true, JSON.stringify(options));
      assert.match(error.message, /ROLLBACK could not be confirmed/);
      return true;
    });
  }
});

test("a fatal rollback error wins over the test's own error (the safety problem is what must be seen)", async () => {
  await assert.rejects(
    scope(fakeConnection({ keepRows: true }), async (db) => {
      await db.insert("users", user());
      throw new Error("the test failed too");
    }),
    (error) => error instanceof E3DbError && error.fatal === true
  );
});

test("if START TRANSACTION fails, the work never runs, nothing is rolled back (nothing started) and the error is NOT fatal", async () => {
  const connection = fakeConnection({ failStart: true });
  let ran = false;
  await assert.rejects(scope(connection, async () => { ran = true; }), (error) => error instanceof E3DbError && error.fatal === false && /ER_LOCK_DEADLOCK/.test(error.message));
  assert.equal(ran, false);
  assert.deepEqual(connection.sent.map((s) => s.sql), ["START TRANSACTION"]);
});

test("after the scope ends, a leaked handle is closed: it can neither read nor insert", async () => {
  const connection = fakeConnection();
  let leaked;
  await scope(connection, async (db) => {
    leaked = db;
  });
  await assert.rejects(leaked.select("SELECT 1 FROM `petcare_test`.`pets`"), /closed/);
  await assert.rejects(leaked.insert("users", user()), /closed/);
  assert.equal(connection.sent.some((s) => /INSERT/.test(s.sql)), false);
});

test("runRolledBack needs a function", async () => {
  await assert.rejects(runRolledBack({ connection: fakeConnection(), run }, "no"), E3DbError);
});

test("a fatal scope error stops the whole test run through the runner", async () => {
  const registry = createRegistry();
  let laterRan = false;
  registry.define({ id: "db.bad-rollback", title: "t", tier: "rolled-back", run: () => scope(fakeConnection({ keepRows: true }), (db) => db.insert("users", user())) });
  registry.define({ id: "db.later", title: "t", tier: "rolled-back", run: async () => { laterRan = true; } });
  const results = await runTests(registry);
  assert.equal(laterRan, false);
  assert.deepEqual(results.map((r) => r.status), ["failed", "skipped"]);
});

// ---------------------------------------------------------------------------
// The committed mode (for later batches; nothing uses it in C1)
// ---------------------------------------------------------------------------

test("committed handle: same guards, no transaction statements, still no update or delete", async () => {
  const connection = fakeConnection();
  const db = createCommittedDb({ connection, run, window });
  assert.equal(db.mode, "committed");
  assert.deepEqual(Object.keys(db).sort(), ["commit", "ids", "insert", "mode", "runId", "select", "stats"]);
  await db.insert("users", user());
  await assert.rejects(db.insert("users", user({ email: "real@example.com" })), /tag/);
  assert.deepEqual(connection.sent.map((s) => s.sql.split(" (")[0]), ["INSERT INTO `petcare_test`.`users`"]);
  assert.equal(connection.sent.some((s) => /START|ROLLBACK|COMMIT/.test(s.sql)), false);
});

test("the rolled-back and committed scopes keep separate manifests (a row from one scope cannot be linked from another)", async () => {
  const connection = fakeConnection();
  let customerId;
  await scope(connection, async (db) => {
    customerId = await db.insert("customers", { first_name: taggedName(run, "C"), email: taggedEmail(run, "c") });
  });
  const committed = createCommittedDb({ connection, run, window });
  await assert.rejects(committed.insert("pets", { customer_id: customerId, name: taggedName(run, "P") }), /customers row inserted in this scope/);
});

// ---------------------------------------------------------------------------
// The statements this file may send
// ---------------------------------------------------------------------------

test("across every scenario, the only statements sent are the two transaction texts, qualified INSERTs, qualified reads and read-backs", async () => {
  const all = [];
  for (const options of [{}, { keepRows: true }, { rollbackFailures: 2 }, { failRead: true }]) {
    const connection = fakeConnection(options);
    await scope(connection, async (db) => {
      await db.insert("users", user());
      await db.select("SELECT COUNT(*) AS n FROM `petcare_test`.`users`");
    }).catch(() => {});
    all.push(...connection.sent.map((s) => s.sql));
  }
  assert.ok(all.length > 12);
  for (const sql of all) {
    const ok =
      sql === "START TRANSACTION" ||
      sql === "ROLLBACK" ||
      /^INSERT INTO `petcare_test`\.`\w+` \(/.test(sql) ||
      /^SELECT COUNT\(\*\) AS (n|leftover) FROM `petcare_test`\.`\w+`/.test(sql);
    assert.equal(ok, true, sql);
    assert.doesNotMatch(sql, /\b(UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE|GRANT|COMMIT)\b/i, sql);
  }
});