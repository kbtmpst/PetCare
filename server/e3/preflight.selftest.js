// OFFLINE self-tests for the E3 read-only preflight (e3/helpers/preflightQueries.js, e3/helpers/preflight.js, and the
// --preflight part of e3/run.js). No MySQL, no password prompt, no server/.env. The "database" is a FAKE object that
// answers from made-up rows and records every statement it is sent.
// (This file mentions words like DELETE only as test data, to prove they are refused.)
// Run:  node --test e3/preflight.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { E3_TABLES, checkSql } from "./helpers/dbGate.js";
import { buildE3Settings, IDENTITY_SQL } from "./helpers/e3Environment.js";
import { createRunContext } from "./helpers/runContext.js";
import {
  START_READ_ONLY_SQL,
  END_TRANSACTION_SQL,
  buildStatements,
  buildDdlStatements,
  candidateWindow,
  parseGrantLine,
  evaluateGrants,
  evaluateDatabases,
  evaluateSession,
  evaluateSchema,
  evaluateTriggers,
  evaluateWindow,
  evaluateLock,
  parseEnumValues,
  verdictOf,
  EXPECTED_COLUMNS,
  SQL_TAG_TEXT_REGEX,
  SQL_TAG_EMAIL_REGEX,
} from "./helpers/preflightQueries.js";
import {
  createSender,
  runPreflight,
  runPoolCheck,
  runPreflightFlow,
  renderReport,
  openConnection,
  POOL_ZONE_SQL,
} from "./helpers/preflight.js";
import { E3SafetyError } from "./helpers/e3Environment.js";

const serverFolder = fileURLToPath(new URL("..", import.meta.url));
const read = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const PASSWORD = "S3cr3t-PREFLIGHT-SENTINEL";
const ROW_TEXT = "ROW-CONTENT-SENTINEL";
const settings = { ...buildE3Settings(), password: PASSWORD };
const run = createRunContext({
  now: new Date("2026-12-01T00:00:00Z"),
  random: () => "a1b2c3",
});

// ---------------------------------------------------------------------------
// A fake MySQL
// ---------------------------------------------------------------------------

const GOOD_IDENTITY = {
  db: "petcare_test",
  account: "petcare_e3_test@localhost",
  session_user_name: "petcare_e3_test@localhost",
  version: "8.0.46",
};
const OK_GRANTS = [
  "GRANT USAGE ON *.* TO `petcare_e3_test`@`localhost`",
  "GRANT SELECT, INSERT, UPDATE ON `petcare\\_test`.* TO `petcare_e3_test`@`localhost`", // the escaped name: exact
];
const ENUMS = {
  "users.role": "enum('admin','staff','customer')",
  "appointments.status":
    "enum('Pending','Confirmed','In Progress','Completed','Cancelled')",
  "transactions.status": "enum('Pending','Paid','Refunded')",
  "transactions.payment_method": "enum('Cash','GCash','Card')",
};
function goodColumns() {
  const rows = [];
  for (const table of E3_TABLES) {
    for (const column of EXPECTED_COLUMNS[table]) {
      rows.push({
        TABLE_NAME: table,
        COLUMN_NAME: column,
        COLUMN_TYPE: ENUMS[`${table}.${column}`] ?? "varchar(50)",
        IS_NULLABLE: "NO",
        COLUMN_KEY: "",
      });
    }
  }
  return rows;
}

// answers[id] overrides the default answer for that statement id. Returns { connection, sent }.
function fakeConnection(answers = {}) {
  const statements = buildStatements({ window: candidateWindow(run) });
  const idBySql = new Map(
    [...statements, ...buildDdlStatements()].map((s) => [s.sql, s.id]),
  );
  const defaults = {
    session: [
      {
        isolation: "REPEATABLE-READ",
        sql_mode:
          "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION",
      },
    ],
    grants: OK_GRANTS.map((line) => ({
      "Grants for petcare_e3_test@localhost": line,
    })),
    databases: [
      { Database: "information_schema" },
      { Database: "performance_schema" },
      { Database: "petcare_test" },
    ],
    columns: goodColumns(),
    foreignKeys: [
      {
        TABLE_NAME: "pets",
        COLUMN_NAME: "customer_id",
        CONSTRAINT_NAME: "fk_pets_customer",
        REFERENCED_TABLE_NAME: "customers",
        REFERENCED_COLUMN_NAME: "id",
      },
    ],
    foreignKeyRules: [
      {
        CONSTRAINT_NAME: "fk_pets_customer",
        TABLE_NAME: "pets",
        REFERENCED_TABLE_NAME: "customers",
        UPDATE_RULE: "RESTRICT",
        DELETE_RULE: "CASCADE",
      },
    ],
    uniqueKeys: [
      {
        TABLE_NAME: "transactions",
        INDEX_NAME: "uq_tx_appt",
        COLUMN_NAME: "appointment_id",
        SEQ_IN_INDEX: 1,
      },
    ],
    checks: [{ TABLE_NAME: "transactions", CONSTRAINT_NAME: "chk_paid" }],
    triggers: [
      {
        TRIGGER_NAME: "t1",
        EVENT_MANIPULATION: "INSERT",
        EVENT_OBJECT_TABLE: "pets",
        ACTION_TIMING: "BEFORE",
      },
    ],
    band: [{ total: 0, tagged: null }],
    window: [{ total: 0, not_cancelled: null }],
    lock: [{ free_lock: 1 }],
    ...Object.fromEntries(
      E3_TABLES.map((t) => [`total:${t}`, [{ total: 3, notes: ROW_TEXT }]]),
    ),
    ...Object.fromEntries(
      E3_TABLES.filter((t) => t !== "transactions").map((t) => [
        `tagged:${t}`,
        [{ tagged: 1 }],
      ]),
    ),
    identity: [GOOD_IDENTITY],
    ...answers,
  };
  const sent = [];
  const connection = {
    async query(sql, params) {
      sent.push({ sql, params });
      if (sql === START_READ_ONLY_SQL || sql === END_TRANSACTION_SQL)
        return [[]];
      if (sql === IDENTITY_SQL) {
        const value = defaults.identity;
        if (value instanceof Error) throw value;
        return [value];
      }
      const id = idBySql.get(sql);
      if (id === undefined)
        throw new Error(`UNEXPECTED SQL reached the fake: ${sql}`);
      const value = defaults[id] ?? [];
      if (value instanceof Error) throw value;
      return [value];
    },
  };
  return { connection, sent };
}

const go = (answers, extra = {}) => {
  const fake = fakeConnection(answers);
  return runPreflight({
    connection: fake.connection,
    settings,
    run,
    ...extra,
  }).then((result) => ({ ...result, sent: fake.sent }));
};
const levels = (result, level) =>
  result.findings.filter((f) => f.level === level);
const text = (result) => renderReport(result).join("\n");

// ---------------------------------------------------------------------------
// The statements
// ---------------------------------------------------------------------------

test("every preflight statement is a read: it passes the SQL gate, uses no SELECT *, and names only qualified E3 tables", () => {
  const all = [
    ...buildStatements({ window: candidateWindow(run) }),
    ...buildDdlStatements(),
  ];
  assert.equal(all.length, 29); // 23 questions + 6 optional table definitions
  const ids = new Set();
  for (const statement of all) {
    assert.equal(
      checkSql(statement.sql).ok,
      true,
      `${statement.id}: ${checkSql(statement.sql).problems.join(" ")}`,
    );
    assert.doesNotMatch(statement.sql, /\*\s*FROM/i, statement.id);
    assert.doesNotMatch(statement.sql, /\bSELECT\s+\*/i, statement.id);
    assert.doesNotMatch(statement.sql, /\bpetcare\s*\./i, statement.id);
    assert.equal(ids.has(statement.id), false, `duplicate id ${statement.id}`);
    ids.add(statement.id);
    assert.ok(Object.isFrozen(statement.params));
  }
});

test("the metadata rules DELETE_RULE and UPDATE_RULE (column names) are not mistaken for commands by the gate", () => {
  const rules = buildStatements({ window: candidateWindow(run) }).find(
    (s) => s.id === "foreignKeyRules",
  );
  assert.match(rules.sql, /UPDATE_RULE, DELETE_RULE/);
  assert.equal(checkSql(rules.sql).ok, true);
});

test("the foreign-key query is scoped to petcare_test on BOTH sides, and every metadata query is scoped to the schema", () => {
  const statements = buildStatements({ window: candidateWindow(run) });
  const fk = statements.find((s) => s.id === "foreignKeys");
  assert.match(
    fk.sql,
    /TABLE_SCHEMA = \? AND REFERENCED_TABLE_SCHEMA = \? AND REFERENCED_TABLE_NAME IS NOT NULL/,
  );
  assert.deepEqual([...fk.params], ["petcare_test", "petcare_test"]);
  for (const id of [
    "columns",
    "foreignKeyRules",
    "uniqueKeys",
    "checks",
    "triggers",
  ]) {
    const statement = statements.find((s) => s.id === id);
    assert.match(statement.sql, /_SCHEMA = \?/, id);
    assert.equal(statement.params[0], "petcare_test", id);
  }
});

test("counts name the six tables fully qualified; tags are matched case-sensitively; transactions has only a total", () => {
  const statements = buildStatements({ window: candidateWindow(run) });
  for (const table of E3_TABLES)
    assert.match(
      statements.find((s) => s.id === `total:${table}`).sql,
      new RegExp(`FROM \`petcare_test\`\\.\`${table}\``),
    );
  assert.equal(
    statements.some((s) => s.id === "tagged:transactions"),
    false,
  );
  for (const id of [
    "tagged:users",
    "tagged:customers",
    "tagged:pets",
    "tagged:services",
    "tagged:appointments",
  ]) {
    assert.match(
      statements.find((s) => s.id === id).sql,
      /REGEXP_LIKE\(\w+, \?, 'c'\)/,
      id,
    );
  }
  const band = statements.find((s) => s.id === "band");
  assert.deepEqual(
    [...band.params],
    [SQL_TAG_TEXT_REGEX, "2089-12-31", "2100-01-01"],
  );
});

test("the tag patterns accept real E3 tags and reject look-alikes (same rules as the JavaScript side)", () => {
  const textPattern = new RegExp(SQL_TAG_TEXT_REGEX);
  const emailPattern = new RegExp(SQL_TAG_EMAIL_REGEX);
  assert.equal(textPattern.test(run.tag), true);
  assert.equal(textPattern.test(`${run.tag} Pet One`), true);
  for (const bad of [
    "e3r-20261201000000-a1b2c3",
    `${run.tag}X`,
    "Maria",
    " E3R-20261201000000-A1B2C3",
    "E3R-2026-A1B2C3",
    "",
  ])
    assert.equal(textPattern.test(bad), false, bad);
  assert.equal(emailPattern.test(`${run.runId}-admin@e3.invalid`), true);
  for (const bad of [
    "maria@example.com",
    `${run.runId}-admin@e3.invalidx`,
    `${run.runId}-admin@e3Xinvalid`,
    "e3r-1-a1b2c3-x@e3.invalid",
  ])
    assert.equal(emailPattern.test(bad), false, bad);
});

test("--show-ddl statements are SHOW reads of the six tables only", () => {
  const ddl = buildDdlStatements();
  assert.equal(ddl.length, 6);
  for (const statement of ddl) {
    assert.match(statement.sql, /^SHOW CREATE TABLE `petcare_test`\.`\w+`$/);
    assert.equal(checkSql(statement.sql).ok, true);
  }
});

// ---------------------------------------------------------------------------
// The flow on a healthy fake database
// ---------------------------------------------------------------------------

test("healthy database: identity FIRST, then a read-only transaction, then the fixed statements in order, then ROLLBACK", async () => {
  const result = await go();
  assert.equal(result.verdict, "PASSED");
  assert.equal(result.stopped, false);
  const sql = result.sent.map((s) => s.sql);
  assert.equal(sql[0], IDENTITY_SQL);
  assert.equal(sql[1], "START TRANSACTION READ ONLY");
  assert.equal(sql[sql.length - 1], "ROLLBACK");
  const ids = buildStatements({ window: candidateWindow(run) }).map(
    (s) => s.id,
  );
  const sentIds = sql
    .slice(2, -1)
    .map(
      (text) =>
        buildStatements({ window: candidateWindow(run) }).find(
          (s) => s.sql === text,
        ).id,
    );
  assert.deepEqual(sentIds, [
    "session",
    "grants",
    "databases",
    "columns",
    "foreignKeys",
    "foreignKeyRules",
    "uniqueKeys",
    "checks",
    "triggers",
    ...E3_TABLES.map((t) => `total:${t}`),
    ...ids.filter((id) => id.startsWith("tagged:")),
    "band",
    "window",
    "lock",
  ]);
  assert.equal(sql.filter((s) => s === "ROLLBACK").length, 1);
});

test("every statement the fake received is a read or one of the exact transaction texts (nothing writes)", async () => {
  const result = await go({}, { showDdl: true });
  for (const { sql } of result.sent) {
    if (sql === START_READ_ONLY_SQL || sql === END_TRANSACTION_SQL) continue;
    assert.equal(checkSql(sql).ok, true, sql);
    assert.doesNotMatch(
      sql,
      /^\s*(INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|DROP|ALTER|CREATE|GRANT|SET|USE|COMMIT)\b/i,
      sql,
    );
  }
  assert.equal(
    result.sent.filter((s) => /^SHOW CREATE TABLE/.test(s.sql)).length,
    6,
  );
  assert.equal(Object.keys(result.ddl).length, 6);
});

test("--show-ddl is opt-in: without it no SHOW CREATE statement is sent", async () => {
  const result = await go();
  assert.equal(
    result.sent.some((s) => /SHOW CREATE/.test(s.sql)),
    false,
  );
  assert.deepEqual(result.ddl, {});
});

test("a healthy report has no UNSAFE or NOT_READY items, warns about invisible triggers when none are returned, and says PASSED", async () => {
  const result = await go({ triggers: [] });
  assert.equal(levels(result, "UNSAFE").length, 0);
  assert.equal(levels(result, "NOT_READY").length, 0);
  assert.ok(levels(result, "WARN").some((f) => f.area === "triggers"));
  assert.match(
    text(result),
    /PREFLIGHT PASSED\. Nothing was inserted, updated or deleted\./,
  );
  assert.equal(result.verdict, "PASSED");
});

test("tagged leftovers from earlier runs are only reported, they do not block", async () => {
  const result = await go({ band: [{ total: "2", tagged: "2" }] });
  assert.equal(result.verdict, "PASSED");
  assert.match(
    text(result),
    /2 appointment\(s\) in that band were created by earlier E3 runs/,
  );
});

// ---------------------------------------------------------------------------
// Identity: first query, stop on failure
// ---------------------------------------------------------------------------

test("wrong identity: only the identity question is sent, the verdict is UNSAFE, and no transaction is started", async () => {
  for (const identity of [
    { ...GOOD_IDENTITY, db: "petcare" },
    { ...GOOD_IDENTITY, account: "root@localhost" },
    { ...GOOD_IDENTITY, session_user_name: "petcare_e3_test@db.example.com" },
    { ...GOOD_IDENTITY, version: "5.7.40" },
    {},
  ]) {
    const result = await go({ identity: [identity] });
    assert.equal(result.verdict, "UNSAFE", JSON.stringify(identity));
    assert.equal(result.stopped, true);
    assert.deepEqual(
      result.sent.map((s) => s.sql),
      [IDENTITY_SQL],
    );
  }
});

test("if the identity question itself fails, nothing else is sent and the error shows its code only", async () => {
  const error = Object.assign(new Error(`access denied for ${PASSWORD}`), {
    code: "ER_ACCESS_DENIED_ERROR",
  });
  const fake = fakeConnection({ identity: error });
  await assert.rejects(
    runPreflight({ connection: fake.connection, settings, run }),
    (thrown) => {
      assert.ok(thrown instanceof E3SafetyError);
      assert.match(thrown.message, /ER_ACCESS_DENIED_ERROR/);
      assert.equal(thrown.message.includes(PASSWORD), false);
      return true;
    },
  );
  assert.deepEqual(
    fake.sent.map((s) => s.sql),
    [IDENTITY_SQL],
  );
});

// ---------------------------------------------------------------------------
// Grants (fail closed)
// ---------------------------------------------------------------------------

const grantee = "`petcare_e3_test`@`localhost`";
const tableGrants = E3_TABLES.map(
  (t) =>
    `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.\`${t}\` TO ${grantee}`,
);

test("grant lines that are exactly what we expect are understood", () => {
  assert.deepEqual(
    parseGrantLine(
      `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.* TO ${grantee}`,
    ),
    {
      ok: true,
      privileges: ["SELECT", "INSERT", "UPDATE"],
      database: "petcare_test",
      table: "*",
      grantee,
      grantOption: false,
    },
  );
  assert.equal(
    parseGrantLine(`GRANT USAGE ON *.* TO ${grantee}`).database,
    "*",
  );
  assert.equal(
    parseGrantLine(
      `GRANT SELECT ON \`petcare_test\`.\`pets\` TO ${grantee} WITH GRANT OPTION`,
    ).grantOption,
    true,
  );
});

test("good grants: the escaped schema-wide grant and per-table grants are accepted with no findings", () => {
  assert.deepEqual(evaluateGrants(OK_GRANTS).findings, []);
  assert.deepEqual(evaluateGrants([OK_GRANTS[0], ...tableGrants]).findings, []);
});

test("an UNESCAPED database-level pattern petcare_test is UNSAFE, because MySQL reads _ as a wildcard", () => {
  const unescaped = `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.* TO ${grantee}`;
  const result = evaluateGrants([OK_GRANTS[0], unescaped]);
  assert.equal(verdictOf(result.findings), "UNSAFE");
  assert.equal(
    result.findings.some((f) => f.level === "WARN"),
    false,
  ); // no longer a warning
  const message = result.findings.find((f) => f.level === "UNSAFE").message;
  assert.match(message, /without escaping the underscore/);
  assert.match(message, /petcare\\_test/); // tells the reader which exact name is required
  // an unescaped schema-wide grant never counts as giving rights: the missing-rights finding is not what saves it
  assert.equal(verdictOf(evaluateGrants([unescaped]).findings), "UNSAFE");
  // read-only and write-capable variants are both unsafe
  for (const privileges of ["SELECT", "SELECT, INSERT, UPDATE"]) {
    assert.equal(
      verdictOf(
        evaluateGrants([
          OK_GRANTS[0],
          `GRANT ${privileges} ON \`petcare_test\`.* TO ${grantee}`,
        ]).findings,
      ),
      "UNSAFE",
      privileges,
    );
  }
  // the exact escaped name, and only that, is accepted at database level; look-alikes are not
  assert.equal(verdictOf(evaluateGrants(OK_GRANTS).findings), "PASSED");
  for (const name of [
    "petcare\\_test2",
    "petcare\\_tes_",
    "petcare_tes\\_t",
    "petcare\\\\_test",
    "PETCARE\\_TEST",
    "petcare\\_",
  ]) {
    const line = `GRANT SELECT, INSERT, UPDATE ON \`${name}\`.* TO ${grantee}`;
    assert.equal(
      verdictOf(evaluateGrants([OK_GRANTS[0], line]).findings),
      "UNSAFE",
      name,
    );
  }
});

test("an unescaped petcare_test in a TABLE-level grant names its database literally, so it is not a pattern", () => {
  assert.deepEqual(evaluateGrants([OK_GRANTS[0], ...tableGrants]).findings, []);
});

test("the full flow: an unescaped database-level grant stops the preflight as UNSAFE before schema, counts or dates", async () => {
  const unescaped = {
    g: `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.* TO ${grantee}`,
  };
  const result = await go({ grants: [{ g: OK_GRANTS[0] }, unescaped] });
  assert.equal(result.verdict, "UNSAFE");
  assert.equal(result.stopped, true);
  assert.equal(
    result.sent.some((s) => /information_schema|COUNT\(\*\)/.test(s.sql)),
    false,
  );
  assert.equal(result.sent[result.sent.length - 1].sql, "ROLLBACK");
});

test("any DELETE privilege is UNSAFE (abort), in any scope", () => {
  for (const line of [
    `GRANT SELECT, INSERT, UPDATE, DELETE ON \`petcare_test\`.* TO ${grantee}`,
    `GRANT DELETE ON \`petcare_test\`.\`pets\` TO ${grantee}`,
  ]) {
    const result = evaluateGrants([OK_GRANTS[0], line, ...OK_GRANTS.slice(1)]);
    assert.equal(verdictOf(result.findings), "UNSAFE", line);
    assert.ok(
      result.findings.some((f) => /DELETE privilege/.test(f.message)),
      line,
    );
  }
});

test("grant parsing FAILS CLOSED: unknown, wildcard, role, column, global, proxy, revoke and unparseable lines are UNSAFE", () => {
  const bad = [
    `GRANT ALL PRIVILEGES ON \`petcare_test\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE, DROP ON \`petcare_test\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE, EXECUTE ON \`petcare_test\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE, CREATE ON \`petcare_test\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE ON \`petcare%\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE ON \`%\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE ON \`petcare\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE ON \`petcare_test2\`.* TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE ON *.* TO ${grantee}`,
    `GRANT SELECT ON \`mysql\`.* TO ${grantee}`,
    `GRANT SELECT (\`id\`) ON \`petcare_test\`.\`pets\` TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.\`mysql_user\` TO ${grantee}`,
    `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.* TO \`someone_else\`@\`localhost\``,
    `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.* TO \`petcare_e3_test\`@\`%\``,
    `GRANT SELECT, INSERT, UPDATE ON \`petcare_test\`.* TO ${grantee} WITH GRANT OPTION`,
    `GRANT \`app_role\`@\`%\` TO ${grantee}`,
    `GRANT PROXY ON \`root\`@\`%\` TO ${grantee}`,
    `REVOKE INSERT ON \`petcare_test\`.* FROM ${grantee}`,
    "GRANT SELECT, INSERT, UPDATE ON petcare_test.* TO petcare_e3_test@localhost",
    "",
    "something completely different",
    null,
    42,
  ];
  for (const line of bad) {
    const result = evaluateGrants([OK_GRANTS[0], ...OK_GRANTS.slice(1), line]);
    assert.equal(verdictOf(result.findings), "UNSAFE", String(line));
  }
  assert.equal(verdictOf(evaluateGrants([]).findings), "UNSAFE");
  assert.equal(verdictOf(evaluateGrants(null).findings), "UNSAFE");
});

test("global rights other than USAGE are UNSAFE", () => {
  for (const privileges of [
    "SELECT",
    "SELECT, INSERT, UPDATE",
    "USAGE, SELECT",
  ]) {
    assert.equal(
      verdictOf(
        evaluateGrants([
          `GRANT ${privileges} ON *.* TO ${grantee}`,
          ...OK_GRANTS.slice(1),
        ]).findings,
      ),
      "UNSAFE",
      privileges,
    );
  }
});

test("missing SELECT, INSERT or UPDATE on a table is NOT READY, not unsafe", () => {
  const result = evaluateGrants([
    OK_GRANTS[0],
    `GRANT SELECT, INSERT ON \`petcare\\_test\`.* TO ${grantee}`,
  ]);
  assert.equal(verdictOf(result.findings), "NOT_READY");
  assert.match(
    result.findings.find((f) => f.level === "NOT_READY").message,
    /users \(UPDATE\)/,
  );
  assert.equal(verdictOf(evaluateGrants([OK_GRANTS[0]]).findings), "NOT_READY");
  const partial = evaluateGrants([OK_GRANTS[0], ...tableGrants.slice(0, 5)]);
  assert.match(
    partial.findings.find((f) => f.level === "NOT_READY").message,
    /transactions/,
  );
});

test("an unsafe grant stops the preflight: schema, counts and dates are NOT asked, ROLLBACK still happens", async () => {
  const result = await go({
    grants: [
      { g: OK_GRANTS[0] },
      {
        g: `GRANT SELECT, INSERT, UPDATE, DELETE ON \`petcare_test\`.* TO ${grantee}`,
      },
    ],
  });
  assert.equal(result.verdict, "UNSAFE");
  assert.equal(result.stopped, true);
  const sql = result.sent.map((s) => s.sql);
  assert.equal(
    sql.some((s) => /information_schema|COUNT\(\*\)|IS_FREE_LOCK/.test(s)),
    false,
  );
  assert.equal(sql.includes("SHOW DATABASES"), true); // grants and databases are judged TOGETHER, then it stops
  assert.equal(sql[sql.length - 1], "ROLLBACK");
  assert.match(text(result), /NOT asked/);
});

test("the raw grant lines are never printed", async () => {
  const marker = "GRANT-LINE-SENTINEL";
  const result = await go({
    grants: [
      { g: `GRANT SELECT ON \`${marker}\`.* TO ${grantee}` },
      { g: `garbage ${marker}` },
    ],
  });
  assert.equal(result.verdict, "UNSAFE");
  assert.equal(text(result).includes("garbage"), false);
  assert.equal(/GRANT SELECT ON/.test(text(result)), false);
});

// ---------------------------------------------------------------------------
// Visible databases
// ---------------------------------------------------------------------------

test("the development database or any other application database is UNSAFE; normal system schemas are fine", () => {
  assert.equal(
    verdictOf(
      evaluateDatabases([
        "information_schema",
        "performance_schema",
        "mysql",
        "sys",
        "petcare_test",
      ]).findings,
    ),
    "PASSED",
  );
  for (const names of [
    ["petcare_test", "petcare"],
    ["petcare_test", "PETCARE"],
    ["petcare_test", "other_app"],
    ["petcare_test", "petcare_test2"],
    ["petcare_test", "petcare_backup"],
  ]) {
    assert.equal(
      verdictOf(evaluateDatabases(names).findings),
      "UNSAFE",
      names.join(),
    );
  }
  assert.equal(
    verdictOf(evaluateDatabases(["information_schema"]).findings),
    "NOT_READY",
  );
  assert.equal(verdictOf(evaluateDatabases(null).findings), "UNSAFE");
  assert.equal(
    verdictOf(evaluateDatabases(["PETCARE_TEST"]).findings),
    "PASSED",
  ); // names compare case-insensitively
});

test("visible database names are printed (names only), and a visible development database stops the preflight", async () => {
  const result = await go({
    databases: [
      { d: "information_schema" },
      { d: "petcare" },
      { d: "petcare_test" },
    ],
  });
  assert.equal(result.verdict, "UNSAFE");
  assert.match(
    text(result),
    /visible: information_schema, petcare, petcare_test/,
  );
  assert.equal(
    result.sent.some((s) => /COUNT\(\*\)/.test(s.sql)),
    false,
  );
});

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const schemaInput = (overrides = {}) => ({
  columns: goodColumns(),
  foreignKeys: [],
  foreignKeyRules: [],
  uniqueKeys: [
    {
      TABLE_NAME: "transactions",
      INDEX_NAME: "u",
      COLUMN_NAME: "appointment_id",
      SEQ_IN_INDEX: 1,
    },
  ],
  checks: [{ TABLE_NAME: "transactions", CONSTRAINT_NAME: "c" }],
  ...overrides,
});

test("a complete schema passes; a missing table, a missing column or a missing enum value is NOT READY", () => {
  assert.equal(verdictOf(evaluateSchema(schemaInput()).findings), "PASSED");

  const noTable = goodColumns().filter((c) => c.TABLE_NAME !== "pets");
  assert.match(
    evaluateSchema(schemaInput({ columns: noTable })).findings.find(
      (f) => f.level === "NOT_READY",
    ).message,
    /Table pets was not found/,
  );

  const noColumn = goodColumns().filter(
    (c) => !(c.TABLE_NAME === "appointments" && c.COLUMN_NAME === "start_time"),
  );
  assert.match(
    evaluateSchema(schemaInput({ columns: noColumn })).findings.find(
      (f) => f.level === "NOT_READY",
    ).message,
    /appointments is missing the column\(s\): start_time/,
  );

  const oldEnum = goodColumns().map((c) =>
    c.TABLE_NAME === "appointments" && c.COLUMN_NAME === "status"
      ? { ...c, COLUMN_TYPE: "enum('Pending','Confirmed','Completed')" }
      : c,
  );
  assert.match(
    evaluateSchema(schemaInput({ columns: oldEnum })).findings.find(
      (f) => f.level === "NOT_READY",
    ).message,
    /appointments\.status does not allow the value\(s\): In Progress, Cancelled/,
  );

  const noRole = goodColumns().map((c) =>
    c.TABLE_NAME === "users" && c.COLUMN_NAME === "role"
      ? { ...c, COLUMN_TYPE: "enum('admin','customer')" }
      : c,
  );
  assert.match(
    evaluateSchema(schemaInput({ columns: noRole })).findings.find(
      (f) => f.level === "NOT_READY",
    ).message,
    /users\.role does not allow the value\(s\): staff/,
  );
});

test("a non-ENUM column (such as varchar) is INFO only; enum parsing handles quotes", () => {
  const varchar = goodColumns().map((c) =>
    c.TABLE_NAME === "users" && c.COLUMN_NAME === "role"
      ? { ...c, COLUMN_TYPE: "varchar(20)" }
      : c,
  );
  const result = evaluateSchema(schemaInput({ columns: varchar }));
  assert.equal(verdictOf(result.findings), "PASSED");
  assert.ok(
    result.findings.some(
      (f) => f.level === "INFO" && /users\.role is not an ENUM/.test(f.message),
    ),
  );
  assert.deepEqual(parseEnumValues("enum('a','b c','it''s')"), [
    "a",
    "b c",
    "it's",
  ]);
  assert.equal(parseEnumValues("varchar(5)"), null);
  assert.equal(parseEnumValues(null), null);
});

test("transactions.appointment_id must be UNIQUE on its own; a combined or missing key is NOT READY", () => {
  assert.equal(
    verdictOf(evaluateSchema(schemaInput({ uniqueKeys: [] })).findings),
    "NOT_READY",
  );
  const combined = [
    {
      TABLE_NAME: "transactions",
      INDEX_NAME: "u",
      COLUMN_NAME: "appointment_id",
      SEQ_IN_INDEX: 1,
    },
    {
      TABLE_NAME: "transactions",
      INDEX_NAME: "u",
      COLUMN_NAME: "status",
      SEQ_IN_INDEX: 2,
    },
  ];
  assert.equal(
    verdictOf(evaluateSchema(schemaInput({ uniqueKeys: combined })).findings),
    "NOT_READY",
  );
  assert.equal(
    verdictOf(
      evaluateSchema(
        schemaInput({
          uniqueKeys: [
            {
              TABLE_NAME: "pets",
              INDEX_NAME: "u",
              COLUMN_NAME: "appointment_id",
              SEQ_IN_INDEX: 1,
            },
          ],
        }),
      ).findings,
    ),
    "NOT_READY",
  );
});

test("foreign keys and delete rules are information; a missing CHECK on transactions is only a warning", () => {
  const result = evaluateSchema(
    schemaInput({
      checks: [],
      foreignKeys: [
        {
          TABLE_NAME: "pets",
          COLUMN_NAME: "customer_id",
          CONSTRAINT_NAME: "fk",
          REFERENCED_TABLE_NAME: "customers",
          REFERENCED_COLUMN_NAME: "id",
        },
      ],
      foreignKeyRules: [
        {
          CONSTRAINT_NAME: "fk",
          TABLE_NAME: "pets",
          REFERENCED_TABLE_NAME: "customers",
          UPDATE_RULE: "RESTRICT",
          DELETE_RULE: "CASCADE",
        },
      ],
    }),
  );
  assert.equal(verdictOf(result.findings), "PASSED");
  assert.ok(
    result.findings.some(
      (f) =>
        f.level === "INFO" &&
        /pets\.customer_id -> customers\.id \(on delete CASCADE\)/.test(
          f.message,
        ),
    ),
  );
  assert.ok(
    result.findings.some((f) => f.level === "WARN" && /CHECK/.test(f.message)),
  );
});

test("triggers: none visible is a WARN (not confirmed absent), visible ones are listed; strict mode off is a WARN", () => {
  assert.equal(evaluateTriggers([]).findings[0].level, "WARN");
  assert.match(
    evaluateTriggers([]).findings[0].message,
    /NOT confirmed absent/,
  );
  assert.match(
    evaluateTriggers([
      {
        EVENT_OBJECT_TABLE: "pets",
        ACTION_TIMING: "BEFORE",
        EVENT_MANIPULATION: "INSERT",
      },
    ]).findings[0].message,
    /1 trigger\(s\) visible: pets:BEFORE INSERT/,
  );
  assert.equal(
    evaluateSession({
      isolation: "REPEATABLE-READ",
      sql_mode: "",
    }).findings.some((f) => f.level === "WARN"),
    true,
  );
  assert.equal(
    evaluateSession({
      isolation: "REPEATABLE-READ",
      sql_mode: "STRICT_ALL_TABLES",
    }).findings.some((f) => f.level === "WARN"),
    false,
  );
});

// ---------------------------------------------------------------------------
// The reserved date band
// ---------------------------------------------------------------------------

test("an appointment that E3 did not create inside the reserved 2090-2099 band is NOT READY; numbers may arrive as text", () => {
  const w = candidateWindow(run);
  assert.equal(
    verdictOf(
      evaluateWindow({ total: "1", tagged: "0" }, { total: 0 }, w).findings,
    ),
    "NOT_READY",
  );
  assert.equal(
    verdictOf(
      evaluateWindow({ total: 3, tagged: 2 }, { total: 0 }, w).findings,
    ),
    "NOT_READY",
  );
  assert.equal(
    verdictOf(
      evaluateWindow({ total: 3, tagged: 3 }, { total: 0 }, w).findings,
    ),
    "PASSED",
  );
  assert.equal(
    verdictOf(
      evaluateWindow({ total: 0, tagged: null }, { total: 0 }, w).findings,
    ),
    "PASSED",
  );
  assert.equal(
    verdictOf(evaluateWindow(undefined, undefined, w).findings),
    "PASSED",
  );
  // a clash in the one sample window is only information (a real run picks another window)
  const clash = evaluateWindow({ total: 0, tagged: null }, { total: 2 }, w);
  assert.equal(verdictOf(clash.findings), "PASSED");
  assert.match(
    clash.findings.map((f) => f.message).join("\n"),
    /2 existing appointment\(s\); a real run would pick another window/,
  );
});

test("the full flow reports NOT READY for a foreign appointment in the band, and nothing was written", async () => {
  const result = await go({ band: [{ total: 1, tagged: 0 }] });
  assert.equal(result.verdict, "NOT_READY");
  assert.match(text(result), /NOT READY/);
  assert.equal(result.sent[result.sent.length - 1].sql, "ROLLBACK");
});

test("the schedule lock: free is INFO, held or unreadable is a WARN", () => {
  assert.equal(evaluateLock({ free_lock: 1 }).findings[0].level, "INFO");
  assert.equal(evaluateLock({ free_lock: "1" }).findings[0].level, "INFO");
  assert.equal(evaluateLock({ free_lock: 0 }).findings[0].level, "WARN");
  assert.equal(evaluateLock({ free_lock: null }).findings[0].level, "WARN");
  assert.equal(evaluateLock(undefined).findings[0].level, "WARN");
});

// ---------------------------------------------------------------------------
// Output hygiene and failures
// ---------------------------------------------------------------------------

test("the password and the contents of rows never appear in the report", async () => {
  const result = await go({}, { showDdl: false });
  const out = text(result);
  assert.equal(out.includes(PASSWORD), false);
  assert.equal(out.includes(ROW_TEXT), false);
  assert.equal(JSON.stringify(result.findings).includes(PASSWORD), false);
});

test("a statement that fails mid-way throws a code-only message, and ROLLBACK is still sent", async () => {
  const error = Object.assign(new Error(`boom ${PASSWORD} ${ROW_TEXT}`), {
    code: "ER_TABLEACCESS_DENIED_ERROR",
  });
  const fake = fakeConnection({ columns: error });
  await assert.rejects(
    runPreflight({ connection: fake.connection, settings, run }),
    (thrown) => {
      assert.ok(thrown instanceof E3SafetyError);
      assert.match(
        thrown.message,
        /step "columns".*ER_TABLEACCESS_DENIED_ERROR/,
      );
      assert.equal(thrown.message.includes(PASSWORD), false);
      assert.equal(thrown.message.includes(ROW_TEXT), false);
      return true;
    },
  );
  assert.equal(fake.sent[fake.sent.length - 1].sql, "ROLLBACK");
});

test("openConnection reports a connection problem by code only", async () => {
  const connect = async () => {
    throw Object.assign(new Error(`bad password ${PASSWORD}`), {
      code: "ECONNREFUSED",
    });
  };
  await assert.rejects(openConnection(settings, { connect }), (thrown) => {
    assert.match(thrown.message, /ECONNREFUSED/);
    assert.equal(thrown.message.includes(PASSWORD), false);
    return true;
  });
  let seen;
  await openConnection(settings, { connect: async (p) => (seen = p) });
  assert.equal(seen.database, "petcare_test");
  assert.equal(seen.user, "petcare_e3_test");
  assert.equal(seen.host, "localhost");
});

// ---------------------------------------------------------------------------
// The app pool check
// ---------------------------------------------------------------------------

function fakePool({
  identity = GOOD_IDENTITY,
  zone = "+08:00",
  config = {},
} = {}) {
  const log = { sent: [], released: 0, ended: 0, created: 0 };
  const poolConnection = {
    async query(sql) {
      log.sent.push(sql);
      if (sql === IDENTITY_SQL) return [[identity]];
      if (sql === POOL_ZONE_SQL) return [[{ zone }]];
      return [[]];
    },
    release() {
      log.released += 1;
    },
  };
  const pool = {
    async getConnection() {
      return poolConnection;
    },
    async end() {
      log.ended += 1;
    },
  };
  const appConfig = {
    db: {
      database: "petcare_test",
      user: "petcare_e3_test",
      host: "localhost",
      port: 3306,
      timezone: "+08:00",
      password: PASSWORD,
      ...config,
    },
  };
  const loadApp = async ({ checkConfig }) => {
    checkConfig(appConfig);
    log.created += 1; // only reached when the configuration was accepted
    return { config: appConfig, pool };
  };
  return { loadApp, log };
}

test("pool check: the app's pool is identified FIRST, then the time zone is read inside a read-only transaction", async () => {
  const { loadApp, log } = fakePool();
  const result = await runPoolCheck({
    settings,
    expectedPassword: PASSWORD,
    loadApp,
  });
  assert.equal(result.verdict, "PASSED");
  assert.deepEqual(log.sent, [
    IDENTITY_SQL,
    "START TRANSACTION READ ONLY",
    POOL_ZONE_SQL,
    "ROLLBACK",
  ]);
  assert.equal(log.released, 1);
  assert.equal(log.ended, 1);
  assert.equal(JSON.stringify(result).includes(PASSWORD), false);
});

test("pool check: a pool on the wrong database or account is UNSAFE and nothing but the identity question is sent", async () => {
  for (const identity of [
    { ...GOOD_IDENTITY, db: "petcare" },
    { ...GOOD_IDENTITY, account: "root@localhost" },
    { ...GOOD_IDENTITY, db: null },
  ]) {
    const { loadApp, log } = fakePool({ identity });
    const result = await runPoolCheck({
      settings,
      expectedPassword: PASSWORD,
      loadApp,
    });
    assert.equal(result.verdict, "UNSAFE");
    assert.deepEqual(log.sent, [IDENTITY_SQL]);
    assert.equal(log.released, 1);
    assert.equal(log.ended, 1);
  }
});

test("pool check: the wrong time zone is NOT READY", async () => {
  const { loadApp } = fakePool({ zone: "SYSTEM" });
  const result = await runPoolCheck({
    settings,
    expectedPassword: PASSWORD,
    loadApp,
  });
  assert.equal(result.verdict, "NOT_READY");
  assert.match(
    result.findings.find((f) => f.level === "NOT_READY").message,
    /SYSTEM/,
  );
});

test("pool check: a configuration that differs from the E3 settings is refused BEFORE any pool is created", async () => {
  for (const config of [
    { database: "petcare" },
    { user: "root" },
    { host: "db.example.com" },
    { port: 3307 },
    { timezone: "+00:00" },
    { password: "another" },
    { password: "" },
  ]) {
    const { loadApp, log } = fakePool({ config });
    await assert.rejects(
      runPoolCheck({ settings, expectedPassword: PASSWORD, loadApp }),
      (thrown) => {
        assert.ok(thrown instanceof E3SafetyError);
        assert.match(thrown.message, /The pool was NOT created/);
        assert.equal(thrown.message.includes(PASSWORD), false);
        return true;
      },
    );
    assert.equal(log.created, 0, JSON.stringify(config));
    assert.deepEqual(log.sent, []);
  }
});

test("pool check: a failing pool statement reports the code only and still releases and closes the pool", async () => {
  const { loadApp, log } = fakePool();
  const failing = async (args) => {
    const app = await loadApp(args);
    app.pool.getConnection = async () => ({
      async query() {
        throw Object.assign(new Error(`oops ${PASSWORD}`), {
          code: "PROTOCOL_CONNECTION_LOST",
        });
      },
      release() {
        log.released += 1;
      },
    });
    return app;
  };
  await assert.rejects(
    runPoolCheck({ settings, expectedPassword: PASSWORD, loadApp: failing }),
    (thrown) => {
      assert.match(thrown.message, /PROTOCOL_CONNECTION_LOST/);
      assert.equal(thrown.message.includes(PASSWORD), false);
      return true;
    },
  );
  assert.equal(log.released, 1);
  assert.equal(log.ended, 1);
});

test("parseGrantLine rejects anything that is not exactly a plain privilege line", () => {
  for (const line of [
    "",
    "nonsense",
    `GRANT \`role\`@\`%\` TO ${grantee}`,
    `GRANT SELECT (\`id\`) ON \`petcare_test\`.\`pets\` TO ${grantee}`,
    `REVOKE SELECT ON \`petcare_test\`.* FROM ${grantee}`,
    null,
    undefined,
    7,
  ]) {
    assert.deepEqual(parseGrantLine(line), { ok: false }, String(line));
  }
});

test("the sender only sends texts from its fixed list, and refuses everything else before it reaches the connection", async () => {
  const reached = [];
  const connection = {
    async query(sql) {
      reached.push(sql);
      return [[]];
    },
  };
  const sender = createSender(connection, ["SELECT 1"]);
  await sender.read("SELECT 1");
  for (const sql of [
    "SELECT 2",
    "SELECT * FROM `petcare_test`.`pets`",
    "DELETE FROM `petcare_test`.`pets` WHERE id = 1",
    "INSERT INTO `petcare_test`.`pets` (name) VALUES ('x')",
  ]) {
    await assert.rejects(sender.read(sql), /not in its fixed list/, sql);
  }
  for (const sql of [
    "COMMIT",
    "START TRANSACTION",
    "SELECT 1",
    "ROLLBACK; DELETE FROM pets",
  ]) {
    await assert.rejects(
      sender.control(sql),
      /Unexpected transaction statement/,
      sql,
    );
  }
  await sender.control("ROLLBACK");
  assert.deepEqual(reached, ["SELECT 1", "ROLLBACK"]);
  // even a text that IS in the list is refused when it is not a read
  const writer = createSender(connection, [
    "DELETE FROM `petcare_test`.`pets` WHERE id = 1",
  ]);
  await assert.rejects(
    writer.read("DELETE FROM `petcare_test`.`pets` WHERE id = 1"),
    /E3 refused this SQL/,
  );
});

// ---------------------------------------------------------------------------
// The whole flow (terminal, password, connection, preflight, pool check) with fakes
// ---------------------------------------------------------------------------

function flowFixture({ answers = {}, poolOptions = {} } = {}) {
  const fake = fakeConnection(answers);
  const pool = fakePool(poolOptions);
  const calls = [];
  let ended = 0;
  const lines = [];
  const options = {
    settings: { ...buildE3Settings() },
    run,
    log: (line) => lines.push(line),
    isTerminal: () => true,
    prompt: async () => {
      calls.push("prompt");
      return PASSWORD;
    },
    openConn: async (given) => {
      calls.push("connect");
      assert.equal(given.password, PASSWORD);
      return { query: fake.connection.query, end: async () => (ended += 1) };
    },
    handOver: async (given, { password }) => {
      calls.push("handOver");
      assert.equal(password, PASSWORD);
      assert.equal(given.user, "petcare_e3_test");
    },
    loadApp: async (args) => {
      calls.push("loadApp");
      return pool.loadApp(args);
    },
  };
  return { options, calls, lines, fake, pool, ended: () => ended };
}

test("flow: terminal, then password, then connect, then preflight, then hand-over, then the pool check; the password is cleared at the end", async () => {
  const f = flowFixture();
  const outcome = await runPreflightFlow(f.options);
  assert.equal(outcome.verdict, "PASSED");
  assert.deepEqual(f.calls, ["prompt", "connect", "handOver", "loadApp"]);
  assert.equal(f.ended(), 1);
  assert.equal(f.options.settings.password, "");
  assert.equal(f.fake.sent[0].sql, IDENTITY_SQL);
  assert.equal(f.pool.log.sent[0], IDENTITY_SQL);
  const out = f.lines.join("\n");
  assert.equal(out.includes(PASSWORD), false);
  assert.match(out, /PREFLIGHT PASSED/);
});

test("flow: no real terminal means no prompt and no connection", async () => {
  const f = flowFixture();
  const outcome = await runPreflightFlow({
    ...f.options,
    isTerminal: () => false,
  });
  assert.match(outcome.refused, /needs a real terminal/);
  assert.deepEqual(f.calls, []);
});

test("flow: an empty or unacceptable password is refused before connecting", async () => {
  const f = flowFixture();
  const outcome = await runPreflightFlow({
    ...f.options,
    prompt: async () => "",
  });
  assert.match(outcome.refused, /password was not accepted/);
  assert.deepEqual(f.calls, []);
});

test("flow: an UNSAFE result skips the hand-over and the pool check entirely, and still closes the connection", async () => {
  const f = flowFixture({
    answers: { databases: [{ d: "petcare" }, { d: "petcare_test" }] },
  });
  const outcome = await runPreflightFlow(f.options);
  assert.equal(outcome.verdict, "UNSAFE");
  assert.deepEqual(f.calls, ["prompt", "connect"]);
  assert.equal(f.ended(), 1);
  assert.equal(f.options.settings.password, "");
  assert.match(f.lines.join("\n"), /pool check was skipped/);
});

test("flow: a wrong identity on the first question skips everything after it", async () => {
  const f = flowFixture({
    answers: { identity: [{ ...GOOD_IDENTITY, db: "petcare" }] },
  });
  const outcome = await runPreflightFlow(f.options);
  assert.equal(outcome.verdict, "UNSAFE");
  assert.deepEqual(f.calls, ["prompt", "connect"]);
  assert.deepEqual(
    f.fake.sent.map((s) => s.sql),
    [IDENTITY_SQL],
  );
});

test("flow: NOT READY on the direct check still runs the pool check, and the combined verdict is NOT READY", async () => {
  const f = flowFixture({ answers: { band: [{ total: 1, tagged: 0 }] } });
  const outcome = await runPreflightFlow(f.options);
  assert.equal(outcome.verdict, "NOT_READY");
  assert.deepEqual(f.calls, ["prompt", "connect", "handOver", "loadApp"]);
});

test("flow: a pool on the wrong database makes the whole run UNSAFE", async () => {
  const f = flowFixture({
    poolOptions: { identity: { ...GOOD_IDENTITY, db: "petcare" } },
  });
  const outcome = await runPreflightFlow(f.options);
  assert.equal(outcome.verdict, "UNSAFE");
});

// ---- the password is cleared on EVERY path (success, refusal, and every kind of failure) ----

test("cleanup: the password is really held during the run (so the clearing checks below mean something) and gone afterwards", async () => {
  const f = flowFixture();
  let heldDuringConnect;
  const openConn = f.options.openConn;
  f.options.openConn = async (given) => {
    heldDuringConnect = given.password;
    return openConn(given);
  };
  await runPreflightFlow(f.options);
  assert.equal(heldDuringConnect, PASSWORD);
  assert.equal(f.options.settings.password, "");
});

test("cleanup: settings.password is cleared when the prompt itself fails", async () => {
  const f = flowFixture();
  f.options.settings.password = "left-over";
  await assert.rejects(
    runPreflightFlow({
      ...f.options,
      prompt: async () => {
        throw new Error("prompt broke");
      },
    }),
    /prompt broke/,
  );
  assert.equal(f.options.settings.password, "");
});

test("cleanup: settings.password is cleared when the password is refused", async () => {
  const f = flowFixture();
  const outcome = await runPreflightFlow({
    ...f.options,
    prompt: async () => "",
  });
  assert.ok(outcome.refused);
  assert.equal(f.options.settings.password, "");
});

test("cleanup: settings.password is cleared when the connection cannot be opened", async () => {
  const f = flowFixture();
  await assert.rejects(
    runPreflightFlow({
      ...f.options,
      openConn: async () => {
        throw new E3SafetyError("could not connect (ECONNREFUSED)");
      },
    }),
    /ECONNREFUSED/,
  );
  assert.equal(f.options.settings.password, "");
});

test("cleanup: settings.password is cleared when a preflight query fails, and the connection is still closed", async () => {
  const error = Object.assign(new Error(`boom ${PASSWORD}`), {
    code: "ER_TABLEACCESS_DENIED_ERROR",
  });
  const f = flowFixture({ answers: { columns: error } });
  await assert.rejects(runPreflightFlow(f.options), (thrown) => {
    assert.equal(thrown.message.includes(PASSWORD), false);
    return true;
  });
  assert.equal(f.options.settings.password, "");
  assert.equal(f.ended(), 1);
});

test("cleanup: settings.password is cleared when the hand-over fails", async () => {
  const f = flowFixture();
  await assert.rejects(
    runPreflightFlow({
      ...f.options,
      handOver: async () => {
        throw new E3SafetyError("hand-over refused");
      },
    }),
    /hand-over refused/,
  );
  assert.equal(f.options.settings.password, "");
});

test("cleanup: settings.password is cleared when the app pool check fails", async () => {
  const f = flowFixture({ poolOptions: { config: { database: "petcare" } } });
  await assert.rejects(runPreflightFlow(f.options), /The pool was NOT created/);
  assert.equal(f.options.settings.password, "");
});

test("cleanup: settings.password is cleared when the result is UNSAFE, NOT READY or PASSED", async () => {
  for (const answers of [
    { databases: [{ d: "petcare" }, { d: "petcare_test" }] },
    { band: [{ total: 1, tagged: 0 }] },
    {},
  ]) {
    const f = flowFixture({ answers });
    await runPreflightFlow(f.options);
    assert.equal(f.options.settings.password, "");
  }
});

test("cleanup: with no terminal the password was never set, and a stale one in the settings is not kept either", async () => {
  const f = flowFixture();
  const outcome = await runPreflightFlow({
    ...f.options,
    isTerminal: () => false,
  });
  assert.ok(outcome.refused);
  assert.equal(f.options.settings.password, "");
});

test("cleanup (source): runPreflightFlow keeps its local password in a variable that a finally block resets, and nothing after the prompt sits outside the try", () => {
  const code = read("helpers/preflight.js");
  const flow = code.slice(
    code.indexOf("export async function runPreflightFlow"),
  );
  assert.match(flow, /let password = "";/);
  assert.match(
    flow,
    /finally \{\s*settings\.password = "";\s*password = "";\s*\}/,
  );
  assert.ok(
    flow.indexOf("try {") < flow.indexOf("await prompt("),
    "the prompt is inside the try",
  );
  assert.ok(
    flow.indexOf("await prompt(") <
      flow.indexOf("finally {\n    settings.password"),
    "the clearing comes after",
  );
  // the password is only ever copied from the local variable, never stored anywhere else
  assert.equal((flow.match(/settings\.password = /g) ?? []).length, 2); // set once after the prompt, cleared once in the finally
});

// ---------------------------------------------------------------------------
// The files themselves
// ---------------------------------------------------------------------------

test("the preflight files contain no write, delete or structure-changing SQL, no SELECT *, no file access and no process.env", () => {
  for (const file of ["helpers/preflightQueries.js", "helpers/preflight.js"]) {
    const code = read(file)
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    for (const pattern of [
      /["'`]\s*(INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|DROP|ALTER|CREATE|GRANT|SET|USE|COMMIT)\s/, // (SQL in these files is written in capitals)
      /\bSELECT\s+\*/i,
      /\.execute\(/,
      /node:fs|["']fs["']/,
      /process\.env/,
      /\bchild_process\b/,
      /dotenv/,
      /\bpetcare\./,
    ]) {
      assert.doesNotMatch(code, pattern, `${file} must not match ${pattern}`);
    }
  }
});

test("the preflight statements are only ever sent through connection.query, in the sender and in the pool check", () => {
  const code = read("helpers/preflight.js");
  // sender.read, sender.control, the pool's fixed-list send, and the pool's two transaction statements
  assert.equal((code.match(/connection\.query\(/g) ?? []).length, 5);
  assert.equal(/\.execute\(|connection\.query\(`/.test(code), false);
});

test("the only non-SELECT, non-SHOW statements are the two exact transaction texts", () => {
  assert.equal(START_READ_ONLY_SQL, "START TRANSACTION READ ONLY");
  assert.equal(END_TRANSACTION_SQL, "ROLLBACK");
  const texts = new Set(
    buildStatements({ window: candidateWindow(run) }).map(
      (s) => s.sql.split(" ")[0],
    ),
  );
  assert.deepEqual([...texts].sort(), ["SELECT", "SHOW"]);
});

test("the new files stay inside server/e3/ and the E3 folder still has nothing that npm test would discover", () => {
  const names = readdirSync(fileURLToPath(new URL("./", import.meta.url)));
  assert.ok(names.includes("preflight.selftest.js"));
  for (const name of names)
    assert.equal(/\.test\.js$|^test/.test(name), false, name);
});

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

function runRunner(args) {
  const environment = { ...process.env };
  for (const name of Object.keys(environment))
    if (/^(DB_|JWT_|E3_|BCRYPT_)/.test(name)) delete environment[name];
  const result = spawnSync(process.execPath, ["e3/run.js", ...args], {
    cwd: serverFolder,
    env: environment,
    encoding: "utf8",
    timeout: 30000,
    input: "",
  });
  return { status: result.status, text: `${result.stdout}\n${result.stderr}` };
}

test("run.js --help lists --preflight and --show-ddl", () => {
  const { status, text } = runRunner(["--help"]);
  assert.equal(status, 0);
  assert.match(text, /--preflight/);
  assert.match(text, /--show-ddl/);
});

test("run.js --preflight without a real terminal stops BEFORE asking for a password or connecting", () => {
  const { status, text } = runRunner(["--preflight"]);
  assert.equal(status, 1);
  assert.match(text, /needs a real terminal/);
  assert.match(text, /Nothing was connected/);
  assert.equal(/Connecting to MySQL/.test(text), false);
});

test("run.js refuses --show-ddl on its own, and refuses --preflight together with another mode", () => {
  let result = runRunner(["--show-ddl"]);
  assert.equal(result.status, 2);
  assert.match(result.text, /only be used together with --preflight/);
  result = runRunner(["--check-only", "--show-ddl"]);
  assert.equal(result.status, 2);
  result = runRunner(["--preflight", "--verify-only"]);
  assert.equal(result.status, 2);
  assert.match(result.text, /Choose only one/);
  result = runRunner(["--preflight", "--check-only"]);
  assert.equal(result.status, 2);
});

test("run.js --preflight refuses a bad host or a polluted terminal before anything else", () => {
  assert.equal(runRunner(["--preflight", "--host=db.example.com"]).status, 1);
});
