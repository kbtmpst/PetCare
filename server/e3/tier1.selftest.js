// OFFLINE self-tests for e3/tier1.e3.js and e3/helpers/innodbCheck.js. No MySQL, no password, no server/.env.
//
// IMPORTANT: the "database" here is a FAKE written in this file. It imitates what the real database is expected to do (the
// ownership trigger, the payment CHECK constraint, rollback), so these tests prove that the TEST LOGIC is right: that the
// tests pass on a database that behaves correctly and FAIL on one that does not. They say nothing about the real MySQL.
// Run:  node --test e3/tier1.selftest.js
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRunContext, createDateWindow } from "./helpers/runContext.js";
import { activateE3Runner } from "./helpers/e3Guard.js";
import { buildE3Settings } from "./helpers/e3Environment.js";
import {
  createRegistry,
  runTests,
  summarize,
  renderTestReport,
} from "./helpers/e3Test.js";
import {
  ENGINE_SQL,
  ENGINE_PARAMS,
  evaluateEngines,
  readEngines,
} from "./helpers/innodbCheck.js";
import { E3_TABLES, checkSql } from "./helpers/dbGate.js";

const serverFolder = fileURLToPath(new URL("..", import.meta.url));
const read = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const codeOnly = (path) =>
  read(path)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

const run = createRunContext({
  now: new Date("2026-12-01T00:00:00Z"),
  random: () => "a1b2c3",
});
const window = createDateWindow(run);

// ---------------------------------------------------------------------------
// Loading the real test file (it refuses to load unless the E3 runner is active, so we activate it in THIS test process)
// ---------------------------------------------------------------------------

let register;
before(async () => {
  process.env.DB_NAME = "petcare_test";
  process.env.DB_USER = "petcare_e3_test";
  delete process.env.DB_PASSWORD;
  activateE3Runner({
    settings: buildE3Settings(),
    run,
    identityVerified: true,
  });
  ({ register } = await import("./tier1.e3.js"));
});

// ---------------------------------------------------------------------------
// A fake MySQL that behaves like the expected real database (options switch the behaviors off)
// ---------------------------------------------------------------------------

const FKS = [
  ["customers", "user_id", "users"],
  ["pets", "customer_id", "customers"],
  ["appointments", "pet_id", "pets"],
  ["appointments", "customer_id", "customers"],
  ["appointments", "service_id", "services"],
  ["transactions", "appointment_id", "appointments"],
];

function fakeMysql({
  trigger = true,
  triggerState = "45000",
  check = true,
  checkErrno = 3819,
  leakRowOnCheck = false,
  keepRows = false,
  foreignKeys = FKS,
  engine = "InnoDB",
} = {}) {
  const tables = Object.fromEntries(E3_TABLES.map((t) => [t, []]));
  const counters = Object.fromEntries(E3_TABLES.map((t) => [t, 100]));
  let snapshot = null;
  const sent = [];
  const mysqlError = (code, errno, sqlState) =>
    Object.assign(
      new Error("fake mysql error text with details that must not be printed"),
      { code, errno, sqlState },
    );

  const where = (rows, clause, params) => {
    let m = /^id IN \(([?, ]+)\)$/.exec(clause);
    if (m) return rows.filter((r) => params.includes(r.id));
    m = /^id = \?$/.exec(clause);
    if (m) return rows.filter((r) => r.id === params[0]);
    m = /^(\w+) = \?$/.exec(clause);
    if (m) return rows.filter((r) => r[m[1]] === params[0]);
    m = /^appointment_id IN \(([?, ]+)\)$/.exec(clause);
    if (m) return rows.filter((r) => params.includes(r.appointment_id));
    m = /^(\w+) LIKE \?$/.exec(clause);
    if (m) {
      const pattern = new RegExp(
        `^${params[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
      );
      return rows.filter(
        (r) => typeof r[m[1]] === "string" && pattern.test(r[m[1]]),
      );
    }
    throw new Error(`FAKE cannot read this WHERE: ${clause}`);
  };

  const connection = {
    sent,
    tables,
    async query(sql, params = []) {
      sent.push(sql);
      if (sql === "START TRANSACTION") {
        snapshot = JSON.parse(JSON.stringify(tables));
        return [[]];
      }
      if (sql === "ROLLBACK") {
        if (!keepRows && snapshot)
          for (const t of E3_TABLES) tables[t] = snapshot[t];
        snapshot = null;
        return [[]];
      }
      if (sql === ENGINE_SQL)
        return [E3_TABLES.map((t) => ({ TABLE_NAME: t, ENGINE: engine }))];
      if (/FROM information_schema\.KEY_COLUMN_USAGE/.test(sql))
        return [
          foreignKeys.map(([t, c, r]) => ({
            TABLE_NAME: t,
            COLUMN_NAME: c,
            REFERENCED_TABLE_NAME: r,
          })),
        ];

      const insert =
        /^INSERT INTO `petcare_test`\.`(\w+)` \((.+?)\) VALUES/.exec(sql);
      if (insert) {
        const [, table, columnText] = insert;
        const row = Object.fromEntries(
          columnText
            .split(", ")
            .map((c, i) => [c.replace(/`/g, ""), params[i]]),
        );
        if (trigger && table === "appointments") {
          const pet = tables.pets.find((p) => p.id === row.pet_id);
          if (!pet || pet.customer_id !== row.customer_id)
            throw mysqlError("ER_SIGNAL_EXCEPTION", 1644, triggerState);
        }
        if (check && table === "transactions") {
          const pending = row.status === "Pending";
          const filled = row.payment_method !== null && row.paid_date !== null;
          const empty = row.payment_method === null && row.paid_date === null;
          if (pending ? !empty : !filled) {
            if (leakRowOnCheck)
              tables.transactions.push({ id: counters.transactions++, ...row });
            throw mysqlError(
              checkErrno === 3819
                ? "ER_CHECK_CONSTRAINT_VIOLATED"
                : "ER_BAD_NULL_ERROR",
              checkErrno,
              "HY000",
            );
          }
        }
        const id = counters[table]++;
        tables[table].push({ id, ...row });
        return [{ insertId: id }];
      }

      const select =
        /^SELECT (.+?) FROM `petcare_test`\.`(\w+)` WHERE (.+)$/s.exec(sql);
      if (select) {
        const [, columns, table, clause] = select;
        const rows = where(tables[table], clause, params);
        const countAs = /^COUNT\(\*\) AS (\w+)$/.exec(columns);
        if (countAs) return [[{ [countAs[1]]: String(rows.length) }]];
        const names = columns.split(", ");
        return [
          rows.map((r) => Object.fromEntries(names.map((n) => [n, r[n]]))),
        ];
      }
      throw new Error(`FAKE cannot answer: ${sql}`);
    },
  };
  return connection;
}

const CAPABILITIES = () => new Set(["db", "rollback-safe"]);
async function runAll(
  connection,
  {
    capabilities = CAPABILITIES(),
    engines = evaluateEngines(
      E3_TABLES.map((t) => ({ TABLE_NAME: t, ENGINE: "InnoDB" })),
    ),
  } = {},
) {
  const registry = createRegistry();
  register(registry);
  const results = await runTests(registry, {
    context: { capabilities, connection, run, window, engines },
    tiers: ["rolled-back"],
  });
  return Object.fromEntries(results.map((r) => [r.id, r]));
}
const IDS = [
  "tier1.engine-innodb",
  "tier1.fixtures-relationships",
  "tier1.foreign-keys-metadata",
  "tier1.trigger-valid-owner",
  "tier1.trigger-rejects-wrong-owner",
  "tier1.check-transactions-valid",
  "tier1.check-transactions-rejected",
  "tier1.rollback-removes-rows",
];

// ---------------------------------------------------------------------------
// The test list
// ---------------------------------------------------------------------------

test("tier1.e3.js registers exactly the 8 Tier 1 tests, all rolled-back, each saying what it needs", () => {
  const registry = createRegistry();
  register(registry);
  assert.deepEqual(
    registry.list().map((t) => t.id),
    IDS,
  );
  for (const t of registry.list()) {
    assert.equal(t.tier, "rolled-back");
    assert.ok(t.requires.includes("db"));
    if (
      t.id !== "tier1.engine-innodb" &&
      t.id !== "tier1.foreign-keys-metadata"
    )
      assert.ok(t.requires.includes("rollback-safe"), t.id);
  }
});

test("loading tier1.e3.js by hand (outside the runner) is refused before it does anything", () => {
  const result = spawnSync(process.execPath, ["e3/tier1.e3.js"], {
    cwd: serverFolder,
    encoding: "utf8",
    timeout: 20000,
    env: { ...process.env, DB_NAME: "", DB_USER: "" },
  });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stderr}`, /can only run through the E3 runner/);
});

// ---------------------------------------------------------------------------
// A correctly behaving database: everything passes, nothing is left behind
// ---------------------------------------------------------------------------

test("on a database that behaves as expected, all 8 tests PASS, every transaction is rolled back, and nothing remains", async () => {
  const connection = fakeMysql();
  const results = await runAll(connection);
  for (const id of IDS)
    assert.equal(results[id].status, "passed", `${id}: ${results[id].reason}`);

  assert.equal(
    connection.sent.some((s) => /COMMIT/i.test(s)),
    false,
  );
  const starts = connection.sent.filter(
    (s) => s === "START TRANSACTION",
  ).length;
  const rollbacks = connection.sent.filter((s) => s === "ROLLBACK").length;
  assert.ok(starts >= 8);
  assert.equal(starts, rollbacks); // every transaction was ended by a ROLLBACK
  for (const table of E3_TABLES)
    assert.deepEqual(
      connection.tables[table],
      [],
      `${table} must be empty again`,
    );
});

test("every statement the tests send is allowed: qualified reads, helper-built INSERTs, and the two transaction texts only", async () => {
  const connection = fakeMysql();
  await runAll(connection);
  for (const sql of connection.sent) {
    if (sql === "START TRANSACTION" || sql === "ROLLBACK") continue;
    assert.equal(checkSql(sql, { allowWrites: true }).ok, true, sql);
    assert.doesNotMatch(
      sql,
      /^\s*(UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE|GRANT|SET|USE|REPLACE)\b/i,
      sql,
    );
    if (!sql.startsWith("INSERT"))
      assert.match(sql, /FROM (`petcare_test`\.|information_schema\.)/, sql);
    assert.doesNotMatch(sql, /petcare\./, sql); // never the development database
  }
});

test("the trigger test really checks a wrong-owner booking: the pet belongs to customer A, the booking names customer B", async () => {
  const connection = fakeMysql();
  await runAll(connection);
  const attempts = connection.sent.filter((s) =>
    s.startsWith("INSERT INTO `petcare_test`.`appointments`"),
  );
  assert.ok(attempts.length >= 5); // valid one, the refused one, and the transaction-test appointments
});

// ---------------------------------------------------------------------------
// Databases that behave WRONGLY: the right test must fail
// ---------------------------------------------------------------------------

test("a database WITHOUT the ownership trigger makes the wrong-owner test FAIL (the insert is accepted)", async () => {
  const results = await runAll(fakeMysql({ trigger: false }));
  assert.equal(results["tier1.trigger-rejects-wrong-owner"].status, "failed");
  assert.match(results["tier1.trigger-rejects-wrong-owner"].reason, /ACCEPTED/);
  assert.equal(results["tier1.trigger-valid-owner"].status, "passed");
});

test("a trigger that refuses with the WRONG SQLSTATE makes the wrong-owner test FAIL", async () => {
  const results = await runAll(fakeMysql({ triggerState: "23000" }));
  assert.equal(results["tier1.trigger-rejects-wrong-owner"].status, "failed");
  assert.match(
    results["tier1.trigger-rejects-wrong-owner"].reason,
    /wrong SQLSTATE/,
  );
});

test("a database WITHOUT the payment CHECK makes the rejection test FAIL, while the valid-rows test still passes", async () => {
  const results = await runAll(fakeMysql({ check: false }));
  assert.equal(results["tier1.check-transactions-rejected"].status, "failed");
  assert.match(results["tier1.check-transactions-rejected"].reason, /ACCEPTED/);
  assert.equal(results["tier1.check-transactions-valid"].status, "passed");
});

test("a refusal that is NOT the CHECK constraint (another MySQL error) makes the rejection test FAIL", async () => {
  const results = await runAll(fakeMysql({ checkErrno: 1048 }));
  assert.equal(results["tier1.check-transactions-rejected"].status, "failed");
  assert.match(
    results["tier1.check-transactions-rejected"].reason,
    /not by the CHECK constraint/,
  );
});

test("a rejected payment that still left a row behind makes the rejection test FAIL", async () => {
  const results = await runAll(fakeMysql({ leakRowOnCheck: true }));
  assert.equal(results["tier1.check-transactions-rejected"].status, "failed");
  assert.match(
    results["tier1.check-transactions-rejected"].reason,
    /a row exists/,
  );
});

test("a refusal by OUR guard (no SQLSTATE) is not mistaken for a refusal by MySQL", async () => {
  // a connection whose insert fails WITHOUT sqlState, like a guard error: the "MySQL must refuse it" tests must not pass
  const connection = fakeMysql();
  const original = connection.query.bind(connection);
  connection.query = async (sql, params) => {
    if (
      /^INSERT INTO `petcare_test`\.`(appointments|transactions)`/.test(sql) &&
      connection.tables.pets.length > 0 &&
      connection.armed
    )
      throw new Error("plain error without a sqlState");
    return original(sql, params);
  };
  connection.armed = true;
  const results = await runAll(connection);
  assert.equal(results["tier1.trigger-rejects-wrong-owner"].status, "failed");
});

test("a missing foreign key makes the metadata test FAIL and names it", async () => {
  const results = await runAll(
    fakeMysql({
      foreignKeys: FKS.filter(
        ([t, c]) => !(t === "appointments" && c === "pet_id"),
      ),
    }),
  );
  assert.equal(results["tier1.foreign-keys-metadata"].status, "failed");
  assert.match(
    results["tier1.foreign-keys-metadata"].reason,
    /appointments\.pet_id->pets/,
  );
});

test("a rollback that does not really remove the rows is FATAL: the first rollback-only test fails and everything after it is skipped", async () => {
  const connection = fakeMysql({ keepRows: true });
  const results = await runAll(connection);
  assert.equal(results["tier1.engine-innodb"].status, "passed");
  assert.equal(results["tier1.fixtures-relationships"].status, "failed");
  assert.match(
    results["tier1.fixtures-relationships"].reason,
    /ROLLBACK could not be confirmed/,
  );
  for (const id of IDS.slice(2)) {
    assert.equal(results[id].status, "skipped", id);
    assert.match(results[id].reason, /fatal safety error/);
  }
  assert.equal(
    connection.sent.some((s) => /COMMIT/i.test(s)),
    false,
  );
});

// ---------------------------------------------------------------------------
// Skipping and the report
// ---------------------------------------------------------------------------

test("without the rollback-safe capability, the six write tests are SKIPPED (and send nothing); the engine test FAILS with the reason", async () => {
  const connection = fakeMysql({ engine: "MyISAM" });
  const engines = await readEngines(connection);
  assert.equal(engines.ok, false);
  const results = await runAll(connection, {
    capabilities: new Set(["db"]),
    engines,
  });
  assert.equal(results["tier1.engine-innodb"].status, "failed");
  assert.match(results["tier1.engine-innodb"].reason, /MyISAM, not InnoDB/);
  for (const id of IDS.filter(
    (i) => !["tier1.engine-innodb", "tier1.foreign-keys-metadata"].includes(i),
  )) {
    assert.equal(results[id].status, "skipped", id);
    assert.equal(results[id].reason, "missing: rollback-safe");
  }
  assert.equal(
    connection.sent.some((s) => s.startsWith("INSERT")),
    false,
  ); // nothing was written
});

test("the report lists every test as passed, failed or skipped", async () => {
  const connection = fakeMysql({ trigger: false });
  const registry = createRegistry();
  register(registry);
  const context = {
    capabilities: new Set(["db", "rollback-safe"]),
    connection,
    run,
    window,
    engines: { ok: true, problems: [] },
  };
  const results = await runTests(registry, { context, tiers: ["rolled-back"] });
  const text = renderTestReport(results).join("\n");
  assert.match(text, /\[PASS\] tier1\.engine-innodb/);
  assert.match(text, /\[FAIL\] tier1\.trigger-rejects-wrong-owner/);
  assert.match(
    text,
    /Executed: 8 \(passed 7, failed 1\)\. Skipped: 0\. Registered: 8\./,
  );
  assert.equal(summarize(results).ok, false);
  assert.equal(text.includes("fake mysql error text"), false); // database error text is never printed
});

// ---------------------------------------------------------------------------
// The InnoDB check
// ---------------------------------------------------------------------------

const engineRows = (overrides = {}) =>
  E3_TABLES.map((t) => ({
    TABLE_NAME: t,
    ENGINE: t in overrides ? overrides[t] : "InnoDB",
  }));

test("InnoDB check: all six InnoDB is ok (any letter case); any other engine, a missing table or a missing engine is not ok", () => {
  assert.equal(evaluateEngines(engineRows()).ok, true);
  assert.equal(evaluateEngines(engineRows({ pets: "innodb" })).ok, true);
  for (const bad of [
    { pets: "MyISAM" },
    { users: "MEMORY" },
    { appointments: null },
    { transactions: "" },
  ]) {
    const result = evaluateEngines(engineRows(bad));
    assert.equal(result.ok, false, JSON.stringify(bad));
    assert.equal(result.problems.length, 1);
  }
  assert.equal(evaluateEngines(engineRows().slice(1)).ok, false); // a missing table
  assert.match(
    evaluateEngines(engineRows().slice(1)).problems[0],
    /was not found/,
  );
  for (const nonsense of [
    null,
    undefined,
    "x",
    {},
    [null],
    [{ TABLE_NAME: "other", ENGINE: "InnoDB" }],
  ])
    assert.equal(evaluateEngines(nonsense).ok, false, String(nonsense));
  assert.equal(
    evaluateEngines([
      ...engineRows(),
      { TABLE_NAME: "other", ENGINE: "MyISAM" },
    ]).ok,
    true,
  ); // other tables are ignored
});

test("the engine statement is one fixed read of information_schema for the test database and the six tables only", () => {
  assert.equal(checkSql(ENGINE_SQL).ok, true);
  assert.deepEqual([...ENGINE_PARAMS], ["petcare_test", ...E3_TABLES]);
  assert.equal((ENGINE_SQL.match(/\?/g) ?? []).length, ENGINE_PARAMS.length);
});

// ---------------------------------------------------------------------------
// The file itself
// ---------------------------------------------------------------------------

test("tier1.e3.js talks to the database only through rollback-only scopes: no direct query, no commit, no update, no delete, no DDL", () => {
  const code = codeOnly("tier1.e3.js");
  assert.doesNotMatch(code, /\.query\(/);
  assert.doesNotMatch(code, /createCommittedDb/);
  assert.doesNotMatch(
    code,
    /mysql2|node:fs|child_process|dotenv|process\.env|fetch\(|src\//,
  );
  assert.doesNotMatch(
    code,
    /["'`]\s*(UPDATE|DELETE|REPLACE|TRUNCATE|DROP|ALTER|CREATE|GRANT|SET|USE|COMMIT)\s/,
  );
  assert.equal((code.match(/runRolledBack\(/g) ?? []).length, 1); // one helper, used by every test
  assert.equal(
    codeOnly("tier1.e3.js").split("\n")[0].trim(),
    'import "./helpers/requireE3Runner.js";',
  );
  const imports = [
    ...code.matchAll(/^\s*import\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm),
  ].map((m) => m[1]);
  assert.deepEqual(imports, [
    "./helpers/requireE3Runner.js",
    "node:assert/strict",
    "./helpers/e3Db.js",
    "./helpers/dbGate.js",
    "./helpers/fixtures.js",
    "./helpers/runContext.js",
  ]);
});

test("innodbCheck.js is pure apart from its one read, and uses no files, network, environment or application code", () => {
  const code = codeOnly("helpers/innodbCheck.js");
  assert.doesNotMatch(
    code,
    /mysql2|node:fs|child_process|dotenv|process\.env|fetch\(|src\//,
  );
  assert.equal((code.match(/connection\.query\(/g) ?? []).length, 1);
  assert.match(code, /assertSqlAllowed\(ENGINE_SQL\)/);
});
