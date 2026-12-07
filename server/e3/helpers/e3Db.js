// E3 GUARDED DATABASE HANDLE (Batch C1): the ONLY way the E3 tests may talk to MySQL directly.
//
// C1 only WRITES and TESTS this code against a fake connection. Nothing here is run against MySQL in this batch.
//
// What the handle can do:
//   select(sql, params)    a read (SELECT or SHOW), after the SQL gate has checked it
//   insert(table, values)  ONE row into one of the six E3 tables. The helper builds the SQL itself (callers cannot send
//                          their own INSERT text), and it refuses anything that is not clearly a fixture of THIS run.
// What it can NOT do, on purpose: UPDATE, DELETE, COMMIT, DDL, raw INSERT text, or touching any other table or database.
// (UPDATE support is not implemented in C1.)
//
// Two modes:
//   "rolled-back"  made by runRolledBack(): everything happens in a transaction that is ALWAYS rolled back. A COMMIT is
//                  impossible (there is no commit method and the gate refuses the text). After the ROLLBACK the helper
//                  READS BACK every id it inserted and requires them all to be gone. If the rollback cannot be confirmed,
//                  it throws a FATAL error and the handle is permanently closed ("fail closed").
//   "committed"    made by createCommittedDb(): inserts are saved immediately (autocommit). For later batches only.
//
// Fixtures can never be mistaken for real data: every row must carry this run's tag (see runContext.js) in its name, note
// or e-mail, and every row it points to (owner, pet, service, appointment) must be a row THIS scope inserted.
import {
  E3_TABLES,
  qualifiedTable,
  checkSql,
  assertSqlAllowed,
} from "./dbGate.js";
import {
  createManifest,
  createDateWindow,
  textBelongsToRun,
  emailBelongsToRun,
} from "./runContext.js";
import { EXPECTED_COLUMNS, END_TRANSACTION_SQL } from "./preflightQueries.js";

// The two exact transaction texts this file may send. (Not SELECT/SHOW, so they are exact constants, not free text.)
export const START_TRANSACTION_SQL = "START TRANSACTION";
export { END_TRANSACTION_SQL };

export class E3DbError extends Error {
  constructor(message, { fatal = false, code } = {}) {
    super(message);
    this.name = "E3DbError";
    this.fatal = fatal;
    if (code !== undefined) this.code = code;
  }
}

// ---------------------------------------------------------------------------
// What an inserted row must look like
// ---------------------------------------------------------------------------

// tagged:   column -> "text" (must start with this run's tag) or "email" (must be this run's tagged address)
// links:    column -> table whose row (inserted in THIS scope) it points to; "required" ones must be present
// The columns come from the schema the preflight checks (EXPECTED_COLUMNS), without the auto-numbered id.
const INSERT_RULES = Object.freeze({
  users: { tagged: { email: "email", full_name: "text" }, links: {} },
  customers: {
    tagged: { email: "email", first_name: "text" },
    links: { user_id: { table: "users", required: false } },
  },
  pets: {
    tagged: { name: "text" },
    links: { customer_id: { table: "customers", required: true } },
  },
  services: { tagged: { name: "text" }, links: {} },
  appointments: {
    tagged: { notes: "text" },
    links: {
      pet_id: { table: "pets", required: true },
      customer_id: { table: "customers", required: true },
      service_id: { table: "services", required: true },
    },
    inWindow: "appointment_date",
  },
  transactions: {
    tagged: { service_name: "text" },
    links: { appointment_id: { table: "appointments", required: true } },
  },
});

const MAX_TEXT = 255;
const isPrimitive = (v) =>
  v === null ||
  typeof v === "string" ||
  (typeof v === "number" && Number.isFinite(v));

// Checks one row. Returns a list of problems (empty = fine). Pure: no connection.
export function checkInsert({ table, values, run, window, manifest }) {
  const problems = [];
  if (!E3_TABLES.includes(table))
    return [
      `"${String(table).slice(0, 30)}" is not a table the E3 tests may use.`,
    ];
  if (values === null || typeof values !== "object" || Array.isArray(values))
    return ["The values must be an object of column: value."];

  const rules = INSERT_RULES[table];
  const allowedColumns = EXPECTED_COLUMNS[table].filter((c) => c !== "id");
  const columns = Object.keys(values);
  if (columns.length === 0) problems.push("No columns were given.");
  for (const column of columns) {
    if (!allowedColumns.includes(column))
      problems.push(
        `"${column.slice(0, 30)}" is not a column the E3 tests may set on ${table}.`,
      );
    else if (!isPrimitive(values[column]))
      problems.push(`${table}.${column} must be text, a number or null.`);
    else if (
      typeof values[column] === "string" &&
      values[column].length > MAX_TEXT
    )
      problems.push(
        `${table}.${column} is longer than ${MAX_TEXT} characters.`,
      );
  }

  for (const [column, kind] of Object.entries(rules.tagged)) {
    const value = values[column];
    const belongs =
      kind === "email"
        ? emailBelongsToRun(run, value)
        : textBelongsToRun(run, value);
    if (!belongs)
      problems.push(
        `${table}.${column} must carry this run's tag (${kind === "email" ? run.runId : run.tag}) so it cannot be mistaken for real data.`,
      );
  }

  for (const [column, link] of Object.entries(rules.links)) {
    const value = values[column];
    if (value === undefined || value === null) {
      if (link.required)
        problems.push(
          `${table}.${column} is required and must point to a ${link.table} row inserted in this scope.`,
        );
    } else if (!manifest.has(link.table, value)) {
      problems.push(
        `${table}.${column} must point to a ${link.table} row inserted in this scope (got ${typeof value === "number" ? value : "a non-number"}).`,
      );
    }
  }

  if (rules.inWindow !== undefined) {
    const date = values[rules.inWindow];
    if (
      typeof date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      date < window.startDate ||
      date > window.endDate
    ) {
      problems.push(
        `${table}.${rules.inWindow} must be a date inside this run's reserved window (${window.startDate} to ${window.endDate}).`,
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

// Every FROM or JOIN must name the test database (fully qualified) or information_schema. A bare table name would depend on
// the connection's default database, so it is refused.
const BARE_SOURCE =
  /\b(?:FROM|JOIN)\s+(?!`petcare_test`\.`|information_schema\.)/i;

function checkSelect(sql, params) {
  const gate = checkSql(sql);
  const problems = [...gate.problems];
  if (gate.ok) {
    const first = /^\s*(?:\/\*.*?\*\/\s*)*([A-Za-z]+)/s
      .exec(sql)?.[1]
      ?.toUpperCase();
    if (first !== "SELECT" && first !== "SHOW")
      problems.push("Only SELECT and SHOW are allowed here.");
    if (BARE_SOURCE.test(sql))
      problems.push(
        "Every FROM or JOIN must use a fully qualified `petcare_test`.`table` (or information_schema).",
      );
    if (/\bINTO\b/i.test(sql)) problems.push("SELECT ... INTO is not allowed.");
  }
  if (!Array.isArray(params) || !params.every(isPrimitive))
    problems.push("The parameters must be a list of text, numbers or null.");
  return problems;
}

// ---------------------------------------------------------------------------
// The handle
// ---------------------------------------------------------------------------

function buildInsertSql(table, columns) {
  const names = columns.map((c) => `\`${c}\``).join(", ");
  const marks = columns.map(() => "?").join(", ");
  return `INSERT INTO ${qualifiedTable(table)} (${names}) VALUES (${marks})`;
}

function createHandle({ connection, run, window, manifest, mode, isOpen }) {
  const counts = { selects: 0, inserts: 0 };
  const assertOpen = () => {
    if (!isOpen()) throw new E3DbError("This database handle is closed.");
  };

  return Object.freeze({
    mode,
    runId: run.runId,

    async select(sql, params = []) {
      assertOpen();
      const problems = checkSelect(sql, params);
      if (problems.length > 0)
        throw new E3DbError(`This read was refused: ${problems.join(" ")}`);
      counts.selects += 1;
      const [rows] = await connection.query(sql, params);
      return Array.isArray(rows) ? rows : [];
    },

    // Inserts ONE row and returns its new id. The id is written into the manifest.
    async insert(table, values) {
      assertOpen();
      const problems = checkInsert({ table, values, run, window, manifest });
      if (problems.length > 0)
        throw new E3DbError(`This insert was refused: ${problems.join(" ")}`);

      const columns = Object.keys(values);
      const sql = buildInsertSql(table, columns);
      assertSqlAllowed(sql, { allowWrites: true });
      if (!sql.startsWith("INSERT INTO `petcare_test`.`"))
        throw new E3DbError(
          "The insert statement was not built as expected. Stopped.",
        );

      counts.inserts += 1;
      const [result] = await connection.query(
        sql,
        columns.map((c) => values[c]),
      );
      const id = Number(result?.insertId);
      if (!Number.isSafeInteger(id) || id < 1)
        throw new E3DbError(
          "MySQL did not report a valid id for the new row. Stopped.",
        );
      manifest.record(table, id);
      return id;
    },

    // The ids this scope inserted (a copy).
    ids(table) {
      return manifest.ids(table);
    },

    stats() {
      return { ...counts };
    },

    // There is no way to save a rolled-back scope. This exists only to give a clear refusal.
    async commit() {
      throw new E3DbError(
        "COMMIT is not allowed: E3 database scopes are never saved by the test code.",
      );
    },
  });
}

// For the later "committed" tier: inserts are saved at once. Needs an explicit decision by the caller.
export function createCommittedDb({
  connection,
  run,
  window = createDateWindow(run),
  manifest = createManifest(run),
}) {
  return createHandle({
    connection,
    run,
    window,
    manifest,
    mode: "committed",
    isOpen: () => true,
  });
}

// Runs work(db) inside a transaction that is ALWAYS rolled back, then READS BACK to prove nothing was kept.
//   1. START TRANSACTION
//   2. work(db)                      (the handle can only SELECT and INSERT; it has no way to commit)
//   3. ROLLBACK                      (always, also when work threw; tried a second time if it fails)
//   4. read back every inserted id   (all of them must be gone)
// If step 3 or 4 fails, the scope is closed for good and a FATAL E3DbError is thrown (it stops the whole run).
// Returns whatever work returned. If work threw, that error is rethrown after a confirmed rollback.
export async function runRolledBack(
  { connection, run, window = createDateWindow(run) },
  work,
) {
  if (typeof work !== "function")
    throw new E3DbError("runRolledBack needs a function to run.");
  const manifest = createManifest(run);
  let open = true;
  const db = createHandle({
    connection,
    run,
    window,
    manifest,
    mode: "rolled-back",
    isOpen: () => open,
  });

  try {
    await connection.query(START_TRANSACTION_SQL);
  } catch (error) {
    open = false;
    throw new E3DbError(
      `The transaction could not be started (code: ${error?.code ?? "unknown"}). Nothing was changed.`,
      { code: error?.code },
    );
  }

  let result;
  let workError;
  let workFailed = false;
  try {
    result = await work(db);
  } catch (error) {
    workFailed = true;
    workError = error;
  }
  open = false; // from here on the handle refuses everything, including a leaked reference used later

  // ---- ROLLBACK, always ----
  let rolledBack = false;
  let lastCode;
  for (let attempt = 0; attempt < 2 && !rolledBack; attempt += 1) {
    try {
      await connection.query(END_TRANSACTION_SQL);
      rolledBack = true;
    } catch (error) {
      lastCode = error?.code;
    }
  }
  if (!rolledBack) {
    throw new E3DbError(
      `ROLLBACK could not be confirmed: it failed twice (code: ${lastCode ?? "unknown"}). Stopping the run.`,
      { fatal: true, code: lastCode },
    );
  }

  // ---- read back: every id this scope inserted must be gone ----
  for (const table of E3_TABLES) {
    const ids = manifest.ids(table);
    if (ids.length === 0) continue;
    let leftover;
    try {
      const sql = `SELECT COUNT(*) AS leftover FROM ${qualifiedTable(table)} WHERE id IN (${ids.map(() => "?").join(", ")})`;
      assertSqlAllowed(sql);
      const [rows] = await connection.query(sql, ids);
      const raw = rows?.[0]?.leftover;
      leftover =
        raw === null || raw === undefined || raw === ""
          ? Number.NaN
          : Number(raw); // a missing answer is NOT zero
    } catch (error) {
      throw new E3DbError(
        `ROLLBACK could not be confirmed: the read-back of ${table} failed (code: ${error?.code ?? "unknown"}). Stopping the run.`,
        { fatal: true, code: error?.code },
      );
    }
    if (leftover !== 0) {
      throw new E3DbError(
        `ROLLBACK could not be confirmed: ${Number.isNaN(leftover) ? "an unreadable number of" : leftover} row(s) of ${table} from this scope are still visible. Stopping the run.`,
        { fatal: true },
      );
    }
  }

  if (workFailed) throw workError;
  return result;
}
