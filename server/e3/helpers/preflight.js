// E3 PREFLIGHT, PART 2: asks MySQL the fixed read-only questions from preflightQueries.js and reports the result.
//
// This is the READ-ONLY preflight. It changes nothing: no INSERT, no UPDATE, no DELETE, no fixtures, no cleanup.
//
// How it stays safe:
//   1. The FIRST thing sent on the connection is the identity question. If the answer is not exactly the E3 database
//      and the E3 account, it stops and asks nothing else (no schema, no grants, no counts).
//   2. Everything after that happens inside START TRANSACTION READ ONLY, and ends with ROLLBACK (also after an error).
//   3. Only statements from a fixed list can be sent (the list is built from preflightQueries.js). Each one is also
//      passed through the SQL gate (SELECT or SHOW only). Nothing is ever built from text that came from the database.
//   4. The grants and the visible databases are judged BEFORE the schema and the counts. If they are unsafe, nothing
//      else is asked.
//   5. It prints names and numbers only: never the password, never a raw privilege line, never the contents of a row.
//
// This file does not read server/.env and never touches process.env. The runner (run.js) supplies the settings.
import {
  E3_ALLOWED,
  checkE3Settings,
  checkServerIdentity,
} from "./safetyGuard.js";
import {
  E3SafetyError,
  IDENTITY_SQL,
  loadConfigAfterChecks,
} from "./e3Environment.js";
import { askHidden } from "../../scripts/terminalPrompt.js";
import { E3_TABLES, assertSqlAllowed, checkPoolIdentity } from "./dbGate.js";
import { createRunContext } from "./runContext.js";
import {
  START_READ_ONLY_SQL,
  END_TRANSACTION_SQL,
  buildStatements,
  buildDdlStatements,
  candidateWindow,
  verdictOf,
  evaluateGrants,
  evaluateDatabases,
  evaluateSession,
  evaluateSchema,
  evaluateTriggers,
  evaluateCounts,
  evaluateWindow,
  evaluateLock,
} from "./preflightQueries.js";

export const POOL_ZONE_SQL = "SELECT @@session.time_zone AS zone";

// A safe sentence for any problem: the error CODE only, never the raw message (it could contain settings or values).
export function describeError(error) {
  return `${error?.name ?? "Error"}, code: ${error?.code ?? "none"}`;
}

const finding = (level, area, message) => ({ level, area, message });

// ---------------------------------------------------------------------------
// Sending statements: only from the fixed list, only reads
// ---------------------------------------------------------------------------

// connection = a mysql2 connection (or a fake). allowedTexts = every exact statement text that may be sent.
export function createSender(connection, allowedTexts) {
  const allowed = new Set(allowedTexts);
  return {
    // Returns the rows. Refuses (throws) anything that is not in the fixed list or is not a read.
    async read(sql, params = []) {
      if (!allowed.has(sql))
        throw new E3SafetyError(
          "The preflight tried to send a statement that is not in its fixed list. Stopped.",
        );
      assertSqlAllowed(sql);
      const [rows] = await connection.query(sql, params);
      return Array.isArray(rows) ? rows : [];
    },
    // The two transaction statements are exact texts, not free text.
    async control(sql) {
      if (sql !== START_READ_ONLY_SQL && sql !== END_TRANSACTION_SQL)
        throw new E3SafetyError("Unexpected transaction statement. Stopped.");
      await connection.query(sql);
    },
  };
}

const firstValue = (row) =>
  row !== null && typeof row === "object" ? Object.values(row)[0] : undefined;

// ---------------------------------------------------------------------------
// The preflight on the E3 connection
// ---------------------------------------------------------------------------

// connection: an open mysql2 connection logged in with the E3 account.
// settings:   the E3 settings (database, user, host...). run: a run context for the sample date window (default: a new one).
// Returns { verdict, findings, stopped, identity, ddl }. Throws E3SafetyError for a statement that could not run.
export async function runPreflight({
  connection,
  settings,
  showDdl = false,
  run = createRunContext(),
}) {
  const window = candidateWindow(run);
  const statements = buildStatements({ window });
  const ddlStatements = showDdl ? buildDdlStatements() : [];
  const byId = Object.fromEntries(
    [...statements, ...ddlStatements].map((s) => [s.id, s]),
  );
  const sender = createSender(connection, [
    IDENTITY_SQL,
    ...Object.values(byId).map((s) => s.sql),
  ]);

  const findings = [];
  const result = (stopped) => ({
    verdict: verdictOf(findings),
    findings,
    stopped,
    identity: null,
    ddl: {},
  });
  let step = "identity";
  let started = false;

  try {
    // ---- 1. The FIRST statement: who am I? Nothing else is asked unless this is exactly right. ----
    const identityRows = await sender.read(IDENTITY_SQL);
    const row = identityRows[0] ?? {};
    const identity = {
      database: row.db,
      account: row.account,
      sessionUser: row.session_user_name,
      version: row.version,
    };
    const identityCheck = checkServerIdentity(identity, settings);
    if (!identityCheck.ok) {
      for (const problem of identityCheck.problems)
        findings.push(finding("UNSAFE", "identity", problem));
      return { ...result(true), identity: null };
    }
    findings.push(
      finding(
        "INFO",
        "identity",
        `database ${identity.database}, account ${identity.account}, MySQL ${identity.version}`,
      ),
    );

    // ---- 2. Everything else is read-only ----
    step = "transaction";
    await sender.control(START_READ_ONLY_SQL);
    started = true;

    const ask = async (id) => {
      step = id;
      return sender.read(byId[id].sql, byId[id].params);
    };

    // ---- 3. Safety first: the session, the account's rights and the visible databases ----
    findings.push(...evaluateSession((await ask("session"))[0]).findings);
    const grantRows = await ask("grants");
    findings.push(...evaluateGrants(grantRows.map(firstValue)).findings);
    const databaseRows = await ask("databases");
    findings.push(...evaluateDatabases(databaseRows.map(firstValue)).findings);
    if (findings.some((f) => f.level === "UNSAFE")) {
      findings.push(
        finding(
          "INFO",
          "stopped",
          "Unsafe account or databases: the schema, the counts and the date checks were NOT asked.",
        ),
      );
      return { ...result(true), identity };
    }

    // ---- 4. The shape of the six tables ----
    const schema = {
      columns: await ask("columns"),
      foreignKeys: await ask("foreignKeys"),
      foreignKeyRules: await ask("foreignKeyRules"),
      uniqueKeys: await ask("uniqueKeys"),
      checks: await ask("checks"),
    };
    findings.push(...evaluateSchema(schema).findings);
    findings.push(...evaluateTriggers(await ask("triggers")).findings);

    // ---- 5. How many rows (numbers only) ----
    const totals = {};
    const tagged = {};
    for (const table of E3_TABLES)
      totals[table] = (await ask(`total:${table}`))[0]?.total;
    for (const table of E3_TABLES) {
      if (byId[`tagged:${table}`] !== undefined)
        tagged[table] = (await ask(`tagged:${table}`))[0]?.tagged;
    }
    findings.push(...evaluateCounts(totals, tagged).findings);

    // ---- 6. The far-future date band, a sample window, and the shop-wide lock ----
    const band = (await ask("band"))[0];
    const windowRow = (await ask("window"))[0];
    findings.push(...evaluateWindow(band, windowRow, window).findings);
    findings.push(...evaluateLock((await ask("lock"))[0]).findings);

    // ---- 7. Only when asked: the table definitions (structure, no data) ----
    const ddl = {};
    for (const statement of ddlStatements) {
      step = statement.id;
      const rows = await sender.read(statement.sql, statement.params);
      const definition =
        rows[0] === undefined ? undefined : Object.values(rows[0])[1];
      ddl[statement.id.slice("ddl:".length)] =
        typeof definition === "string" ? definition : "(not available)";
    }
    return { ...result(false), identity, ddl };
  } catch (error) {
    if (error instanceof E3SafetyError) throw error;
    throw new E3SafetyError(
      `The preflight could not finish at step "${step}" (${describeError(error)}). Nothing was changed.`,
    );
  } finally {
    if (started) {
      try {
        await sender.control(END_TRANSACTION_SQL); // nothing was written; this just closes the read-only transaction
      } catch {
        // the connection is closed right after this anyway
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The application pool check (the app's own pool, in the E3 environment)
// ---------------------------------------------------------------------------

// loadApp: async () => ({ config, pool }). The default imports the app's own config and pool; tests hand in fakes.
// It is called ONLY AFTER the direct connection passed and config/env.js was loaded with the E3 settings.
// expectedPassword is compared, never printed.
export async function runPoolCheck({ settings, expectedPassword, loadApp }) {
  const findings = [];
  let pool;
  let connection;
  let started = false;
  let step = "config";

  try {
    const { pool: appPool } = await loadApp({
      checkConfig: (config) => {
        // Before the pool is created: the app's configuration must hold exactly the E3 values.
        const db = config?.db ?? {};
        const wrong = [];
        if (db.database !== settings.database) wrong.push("database");
        if (db.user !== settings.user) wrong.push("user");
        if (db.host !== settings.host) wrong.push("host");
        if (db.port !== settings.port) wrong.push("port");
        if (db.timezone !== settings.timezone) wrong.push("time zone");
        if (
          typeof expectedPassword !== "string" ||
          expectedPassword === "" ||
          db.password !== expectedPassword
        )
          wrong.push("password");
        if (wrong.length > 0)
          throw new E3SafetyError(
            `The app's configuration differs from the E3 settings (${wrong.join(", ")}). The pool was NOT created.`,
          );
      },
    });
    pool = appPool;
    findings.push(
      finding(
        "INFO",
        "pool",
        "the app's configuration holds exactly the E3 settings",
      ),
    );

    const sender = { allowed: new Set([IDENTITY_SQL, POOL_ZONE_SQL]) };
    step = "connection";
    connection = await pool.getConnection();
    const send = async (sql) => {
      if (!sender.allowed.has(sql))
        throw new E3SafetyError(
          "The pool check tried to send a statement that is not in its fixed list. Stopped.",
        );
      assertSqlAllowed(sql);
      const [rows] = await connection.query(sql);
      return rows;
    };

    // FIRST statement on the app's pool: who am I?
    step = "identity";
    const row = (await send(IDENTITY_SQL))?.[0] ?? {};
    const poolIdentity = checkPoolIdentity({
      db: row.db,
      account: row.account,
    });
    const serverIdentity = checkServerIdentity(
      {
        database: row.db,
        account: row.account,
        sessionUser: row.session_user_name,
        version: row.version,
      },
      settings,
    );
    for (const problem of [
      ...poolIdentity.problems,
      ...serverIdentity.problems,
    ])
      findings.push(finding("UNSAFE", "pool", problem));
    if (findings.some((f) => f.level === "UNSAFE"))
      return { findings, verdict: verdictOf(findings) };
    findings.push(
      finding(
        "INFO",
        "pool",
        `the app's pool is connected to ${row.db} as ${row.account}`,
      ),
    );

    step = "time zone";
    await connection.query(START_READ_ONLY_SQL);
    started = true;
    const zone = (await send(POOL_ZONE_SQL))?.[0]?.zone;
    if (zone === E3_ALLOWED.timezone)
      findings.push(
        finding("INFO", "pool", `the app's pool uses time zone ${zone}`),
      );
    else
      findings.push(
        finding(
          "NOT_READY",
          "pool",
          `the app's pool uses time zone ${String(zone).slice(0, 20)}, not ${E3_ALLOWED.timezone}.`,
        ),
      );
    return { findings, verdict: verdictOf(findings) };
  } catch (error) {
    if (error instanceof E3SafetyError) throw error;
    throw new E3SafetyError(
      `The app pool check could not finish at step "${step}" (${describeError(error)}). Nothing was changed.`,
    );
  } finally {
    if (connection !== undefined) {
      try {
        if (started) await connection.query(END_TRANSACTION_SQL);
      } catch {
        // released below
      }
      try {
        connection.release();
      } catch {
        // nothing useful to do
      }
    }
    if (pool !== undefined) {
      try {
        await pool.end();
      } catch {
        // the process is about to finish
      }
    }
  }
}

// The default loadApp used by the runner: config first (already loaded by the runner), the check, and ONLY THEN the pool.
export async function defaultLoadApp({ checkConfig }) {
  const { config } = await import("../../src/config/env.js"); // cached: the runner loaded it with the E3 settings
  checkConfig(config);
  const { pool } = await import("../../src/data/database/pool.js"); // creates the pool from the verified config
  return { config, pool };
}

// ---------------------------------------------------------------------------
// Opening the E3 connection
// ---------------------------------------------------------------------------

async function defaultConnect(parameters) {
  const mysql = await import("mysql2/promise");
  return mysql.createConnection(parameters);
}

// Opens ONE plain connection with the E3 settings. The caller must end it. "connect" lets the tests use a fake.
export async function openConnection(
  settings,
  { connect = defaultConnect } = {},
) {
  try {
    return await connect({
      host: settings.host,
      port: settings.port,
      user: settings.user,
      password: settings.password,
      database: settings.database,
      connectTimeout: 10000,
      dateStrings: true,
    });
  } catch (error) {
    throw new E3SafetyError(
      `Could not connect to MySQL at ${settings.host}:${settings.port} (${describeError(error)}).`,
    );
  }
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

const ORDER = ["UNSAFE", "NOT_READY", "WARN", "INFO"];
const MEANING = {
  PASSED: "PREFLIGHT PASSED. Nothing was inserted, updated or deleted.",
  NOT_READY:
    "NOT READY. The test database is not in the shape the tests need. Nothing was changed.",
  UNSAFE: "UNSAFE. Stopped. Nothing was changed.",
};

// findings: the list from runPreflight (and the pool check). Returns the lines to print.
export function renderReport({ findings, verdict, ddl = {} }) {
  const lines = [];
  for (const level of ORDER) {
    const items = findings.filter((f) => f.level === level);
    if (items.length === 0) continue;
    lines.push("", `${level} (${items.length})`);
    for (const item of items) lines.push(`  [${item.area}] ${item.message}`);
  }
  for (const [table, text] of Object.entries(ddl))
    lines.push(
      "",
      `Definition of ${table} (structure only):`,
      ...String(text)
        .split("\n")
        .map((l) => `  ${l}`),
    );
  lines.push("", MEANING[verdict] ?? verdict);
  return lines;
}

// ---------------------------------------------------------------------------
// The whole --preflight run (called by run.js after the offline safety checks and the .env isolation)
// ---------------------------------------------------------------------------

// Order: real terminal -> hidden password prompt -> password check -> ONE direct connection -> identity first, then the
// read-only questions -> (only if nothing was unsafe) the app-pool check through the E3-isolated config -> report.
// The other options exist so the self-tests can use fakes. Returns { verdict } or { refused, problems }.
export async function runPreflightFlow({
  settings,
  showDdl = false,
  log = console.log,
  isTerminal = () =>
    Boolean(process.stdin.isTTY) &&
    typeof process.stdin.setRawMode === "function",
  prompt = askHidden,
  openConn = openConnection,
  handOver = loadConfigAfterChecks,
  loadApp = defaultLoadApp,
  run = createRunContext(),
}) {
  if (!isTerminal())
    return {
      refused:
        "The password must be typed at a hidden prompt, which needs a real terminal. Nothing was connected.",
      problems: [],
    };

  // From the moment the password is typed, EVERYTHING below runs inside try ... finally. Whatever happens (a refusal, a
  // connection problem, a failed query, an unsafe result), the finally block clears the password from the settings
  // object and from the local variable. (JavaScript cannot wipe the old text from memory; this removes every reference
  // this run still holds.)
  let password = "";
  let findings;
  let ddl;
  try {
    password = await prompt(
      `Password for MySQL account "${settings.user}" (typing is hidden): `,
    );
    settings.password = password;

    const passwordCheck = checkE3Settings(settings, { requirePassword: true });
    if (!passwordCheck.ok)
      return {
        refused: "The password was not accepted.",
        problems: passwordCheck.problems,
      };

    log(
      `\nConnecting to MySQL at ${settings.host}:${settings.port} for the READ-ONLY preflight...`,
    );
    const connection = await openConn(settings);
    let direct;
    try {
      direct = await runPreflight({ connection, settings, showDdl, run });
    } finally {
      try {
        await connection.end();
      } catch {
        // nothing useful to do: the process is about to finish anyway
      }
    }

    findings = direct.findings;
    ddl = direct.ddl;
    if (verdictOf(findings) !== "UNSAFE") {
      // The password goes to config/env.js through the same temporary hand-over as --verify-only (removed from
      // process.env again straight away). Only then may the app's own pool be created.
      await handOver(settings, { password });
      const pool = await runPoolCheck({
        settings,
        expectedPassword: password,
        loadApp,
      });
      findings = [...findings, ...pool.findings];
    } else {
      log(
        "(The app pool check was skipped because the account was reported unsafe.)",
      );
    }
  } finally {
    settings.password = "";
    password = "";
  }

  const verdict = verdictOf(findings);
  for (const line of renderReport({ findings, verdict, ddl })) log(line);
  return { verdict, findings };
}
