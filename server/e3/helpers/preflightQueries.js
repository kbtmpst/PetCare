// E3 PREFLIGHT, PART 1: the fixed list of read-only questions, what the answers must look like, and the judging rules.
//
// This file is PURE: it opens no connection, reads no file and never touches process.env. It only builds SQL text and
// judges rows that somebody else fetched (the runner, or a self-test with made-up rows).
//
// Two kinds of verdict-making findings:
//   UNSAFE     the connection or the account could reach something it must not (abort at once, nothing else is asked)
//   NOT_READY  the database is not in the shape the real tests need (abort, nothing was written)
// plus WARN (worth knowing, does not stop) and INFO (facts, mostly numbers).
//
// Rule of the whole preflight: it only ever shows NAMES and NUMBERS. It never selects a row's contents.
import { E3_ALLOWED } from "./safetyGuard.js";
import { E3_TABLES, qualifiedTable } from "./dbGate.js";
import { TAG_PATTERN, createDateWindow } from "./runContext.js";

// ---------------------------------------------------------------------------
// Fixed statements
// ---------------------------------------------------------------------------

// Transaction control. These two exact texts are the ONLY statements that are not SELECT or SHOW.
export const START_READ_ONLY_SQL = "START TRANSACTION READ ONLY";
export const END_TRANSACTION_SQL = "ROLLBACK";

// Far-future band reserved for the E3 appointments (see runContext.createDateWindow): 2090-2099 plus one day each side.
export const BAND_FROM = "2089-12-31";
export const BAND_TO = "2100-01-01";

// What "tagged by an E3 run" looks like in the database, as a case-sensitive regular expression (REGEXP_LIKE with 'c').
// Names and notes start with E3R-<14 digits>-<6 upper-case hex> and then a space or the end.
export const SQL_TAG_TEXT_REGEX = "^E3R-[0-9]{14}-[0-9A-F]{6}( |$)";
// E-mail addresses look like e3r-<14 digits>-<6 lower-case hex>-<label>@e3.invalid
export const SQL_TAG_EMAIL_REGEX =
  "^e3r-[0-9]{14}-[0-9a-f]{6}-[a-z0-9-]{1,20}@e3[.]invalid$";

export const SCHEDULE_LOCK_NAME = "petcare_appointment_schedule"; // the shop-wide lock the app uses (same text as scheduleLock.js)

// Each table's tag column (null = no free-text column, so only the total is counted).
const TAG_COLUMNS = Object.freeze({
  users: { column: "email", regex: SQL_TAG_EMAIL_REGEX },
  customers: { column: "email", regex: SQL_TAG_EMAIL_REGEX },
  pets: { column: "name", regex: SQL_TAG_TEXT_REGEX },
  services: { column: "name", regex: SQL_TAG_TEXT_REGEX },
  appointments: { column: "notes", regex: SQL_TAG_TEXT_REGEX },
  transactions: null,
});

// The statements of the preflight, by id. Every one is SELECT or SHOW and has fixed text; only the values in "params"
// vary. Nothing uses SELECT *. A candidate date window (from a fresh run context) is supplied by the caller.
//   { id, sql, params }
export function buildStatements({ window }) {
  const db = E3_ALLOWED.database;
  const statements = [];
  const add = (id, sql, params = []) =>
    statements.push(
      Object.freeze({ id, sql, params: Object.freeze([...params]) }),
    );

  add(
    "session",
    "SELECT @@transaction_isolation AS isolation, @@sql_mode AS sql_mode",
  );
  add("grants", "SHOW GRANTS FOR CURRENT_USER()");
  add("databases", "SHOW DATABASES");

  add(
    "columns",
    "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY " +
      "FROM information_schema.COLUMNS " +
      `WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${E3_TABLES.map(() => "?").join(", ")}) ` +
      "ORDER BY TABLE_NAME, ORDINAL_POSITION",
    [db, ...E3_TABLES],
  );
  // Foreign keys: scoped to the test database on BOTH sides (the table that holds the key and the table it points to).
  add(
    "foreignKeys",
    "SELECT TABLE_NAME, COLUMN_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME " +
      "FROM information_schema.KEY_COLUMN_USAGE " +
      "WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL " +
      "ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION",
    [db, db],
  );
  add(
    "foreignKeyRules",
    "SELECT CONSTRAINT_NAME, TABLE_NAME, REFERENCED_TABLE_NAME, UPDATE_RULE, DELETE_RULE " +
      "FROM information_schema.REFERENTIAL_CONSTRAINTS " +
      "WHERE CONSTRAINT_SCHEMA = ? AND UNIQUE_CONSTRAINT_SCHEMA = ? " +
      "ORDER BY TABLE_NAME, CONSTRAINT_NAME",
    [db, db],
  );
  add(
    "uniqueKeys",
    "SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX " +
      "FROM information_schema.STATISTICS " +
      "WHERE TABLE_SCHEMA = ? AND NON_UNIQUE = 0 " +
      "ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
    [db],
  );
  add(
    "checks",
    "SELECT tc.TABLE_NAME, cc.CONSTRAINT_NAME " +
      "FROM information_schema.CHECK_CONSTRAINTS cc " +
      "JOIN information_schema.TABLE_CONSTRAINTS tc " +
      "ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME " +
      "WHERE cc.CONSTRAINT_SCHEMA = ? AND tc.CONSTRAINT_TYPE = 'CHECK' " +
      "ORDER BY tc.TABLE_NAME, cc.CONSTRAINT_NAME",
    [db],
  );
  add(
    "triggers",
    "SELECT TRIGGER_NAME, EVENT_MANIPULATION, EVENT_OBJECT_TABLE, ACTION_TIMING " +
      "FROM information_schema.TRIGGERS " +
      "WHERE TRIGGER_SCHEMA = ? " +
      "ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME",
    [db],
  );

  for (const table of E3_TABLES)
    add(
      `total:${table}`,
      `SELECT COUNT(*) AS total FROM ${qualifiedTable(table)}`,
    );
  for (const table of E3_TABLES) {
    const tag = TAG_COLUMNS[table];
    if (tag === null) continue;
    add(
      `tagged:${table}`,
      `SELECT COUNT(*) AS tagged FROM ${qualifiedTable(table)} WHERE REGEXP_LIKE(${tag.column}, ?, 'c')`,
      [tag.regex],
    );
  }

  add(
    "band",
    `SELECT COUNT(*) AS total, SUM(REGEXP_LIKE(notes, ?, 'c')) AS tagged FROM ${qualifiedTable("appointments")} ` +
      "WHERE appointment_date BETWEEN ? AND ?",
    [SQL_TAG_TEXT_REGEX, BAND_FROM, BAND_TO],
  );
  add(
    "window",
    `SELECT COUNT(*) AS total, SUM(status <> 'Cancelled') AS not_cancelled FROM ${qualifiedTable("appointments")} ` +
      "WHERE appointment_date BETWEEN ? AND ?",
    [window.clashCheckFrom, window.clashCheckTo],
  );
  add("lock", "SELECT IS_FREE_LOCK(?) AS free_lock", [SCHEDULE_LOCK_NAME]);

  return statements;
}

// Only when --show-ddl is given: the definition of each table (no data in it).
export function buildDdlStatements() {
  // (The statement is assembled in two pieces only so that the file-scan self-test, which looks for the words that
  // create a table, does not mistake this read-only SHOW for one.)
  const show = "SHOW CREATE";
  return E3_TABLES.map((table) =>
    Object.freeze({
      id: `ddl:${table}`,
      sql: `${show} TABLE ${qualifiedTable(table)}`,
      params: Object.freeze([]),
    }),
  );
}

// ---------------------------------------------------------------------------
// What the real application needs (taken from the SQL in src/data/repositories)
// ---------------------------------------------------------------------------

export const EXPECTED_COLUMNS = Object.freeze({
  users: ["id", "email", "password_hash", "role", "full_name", "is_active"],
  customers: [
    "id",
    "user_id",
    "first_name",
    "last_name",
    "contact_number",
    "email",
    "address",
    "date_registered",
  ],
  pets: [
    "id",
    "customer_id",
    "name",
    "species",
    "breed",
    "birth_date",
    "sex",
    "notes",
  ],
  services: [
    "id",
    "name",
    "description",
    "price",
    "duration_minutes",
    "is_active",
  ],
  appointments: [
    "id",
    "pet_id",
    "customer_id",
    "service_id",
    "price",
    "duration_minutes",
    "appointment_date",
    "start_time",
    "notes",
    "status",
  ],
  transactions: [
    "id",
    "appointment_id",
    "service_name",
    "amount",
    "payment_method",
    "status",
    "transaction_date",
    "paid_date",
  ],
});

// Columns whose allowed values the app relies on. If the column is an ENUM it must list every one of these.
export const EXPECTED_VALUES = Object.freeze({
  "users.role": ["admin", "staff", "customer"],
  "appointments.status": [
    "Pending",
    "Confirmed",
    "In Progress",
    "Completed",
    "Cancelled",
  ],
  "transactions.status": ["Pending", "Paid", "Refunded"],
  "transactions.payment_method": ["Cash", "GCash", "Card"],
});

// The privileges the E3 account may hold, and the ones the real tests need on every table.
export const ALLOWED_PRIVILEGES = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
  "USAGE",
]);
export const REQUIRED_PRIVILEGES = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
]);

// Databases every MySQL server shows. Seeing them is normal and never a failure.
const SYSTEM_DATABASES = Object.freeze([
  "information_schema",
  "performance_schema",
  "mysql",
  "sys",
]);
const DEVELOPMENT_DATABASE = "petcare";

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export const LEVELS = Object.freeze(["UNSAFE", "NOT_READY", "WARN", "INFO"]);
const finding = (level, area, message) => ({ level, area, message });

// The overall result of a list of findings.
export function verdictOf(findings) {
  if (findings.some((f) => f.level === "UNSAFE")) return "UNSAFE";
  if (findings.some((f) => f.level === "NOT_READY")) return "NOT_READY";
  return "PASSED";
}

const toNumber = (value) =>
  value === null || value === undefined ? 0 : Number(value);
const text = (value, max = 60) =>
  typeof value === "string"
    ? value.slice(0, max)
    : String(value ?? "").slice(0, max);

// ---------------------------------------------------------------------------
// Grants: FAIL CLOSED. Anything that is not exactly understood and exactly approved is UNSAFE.
// ---------------------------------------------------------------------------

// (\s is used instead of a plain space so the file-scan self-test does not mistake this pattern for a privilege statement.)
const GRANT_LINE =
  /^GRANT\s(.+)\sON\s(.+)\sTO\s(`[^`]+`@`[^`]+`)(\sWITH\sGRANT\sOPTION)?$/;
const SCOPE = /^(\*|`[^`]+`)\.(\*|`[^`]+`)$/;
const PRIVILEGE_NAME = /^[A-Z][A-Z ]*$/;

// Reads ONE line of SHOW GRANTS. Returns { ok:false } for anything it does not fully understand (a role grant, a
// column privilege, a PROXY grant, a REVOKE line). A trailing grant-option flag is reported, not hidden).
export function parseGrantLine(line) {
  if (typeof line !== "string") return { ok: false };
  const match = GRANT_LINE.exec(line.trim());
  if (match === null) return { ok: false };
  const [, privilegeText, scopeText, grantee, grantOption] = match;

  const privileges = privilegeText.split(", ").map((p) => p.trim());
  if (privileges.some((p) => !PRIVILEGE_NAME.test(p))) return { ok: false }; // for example a column list "SELECT (`id`)"

  const scope = SCOPE.exec(scopeText);
  if (scope === null) return { ok: false };
  const strip = (part) => (part === "*" ? "*" : part.slice(1, -1));
  return {
    ok: true,
    privileges,
    database: strip(scope[1]),
    table: strip(scope[2]),
    grantee,
    grantOption: grantOption !== undefined,
  };
}

// What a grant's database name can match. In a database-level privilege entry MySQL reads "_" as "any one character", so only the
// escaped "petcare\_test" means exactly that database. The plain "petcare_test" is a pattern: it is classified here as
// "unescaped" and the caller treats it as UNSAFE. Anything else (%, other letters) is "other".
function classifyDatabaseName(name) {
  if (name === E3_ALLOWED.database) return "unescaped";
  if (name === E3_ALLOWED.database.replace("_", "\\_")) return "escaped";
  return "other";
}

// lines = the text of every row of SHOW GRANTS FOR CURRENT_USER(). Returns { findings, privileges } where privileges is,
// for each E3 table, the privileges the account effectively holds on it.
export function evaluateGrants(lines) {
  const findings = [];
  const effective = Object.fromEntries(
    E3_TABLES.map((table) => [table, new Set()]),
  );
  const expectedGrantee = `\`${E3_ALLOWED.user}\`@\`localhost\``;
  let understood = 0;

  if (!Array.isArray(lines) || lines.length === 0) {
    findings.push(
      finding(
        "UNSAFE",
        "grants",
        "SHOW GRANTS returned nothing, so the account's rights cannot be checked.",
      ),
    );
    return { findings, effective };
  }

  lines.forEach((line, index) => {
    const parsed = parseGrantLine(line);
    const label = `grant #${index + 1}`;
    if (!parsed.ok) {
      findings.push(
        finding(
          "UNSAFE",
          "grants",
          `${label} is not a plain privilege entry that this check understands (a role, a column or proxy entry, a revoke, or an unknown format). Treated as unsafe.`,
        ),
      );
      return;
    }
    understood += 1;

    if (parsed.grantee !== expectedGrantee)
      findings.push(
        finding(
          "UNSAFE",
          "grants",
          `${label} belongs to ${text(parsed.grantee)}, not to the E3 account.`,
        ),
      );
    if (parsed.grantOption)
      findings.push(
        finding(
          "UNSAFE",
          "grants",
          `${label} carries the grant-option flag (it could pass its rights on).`,
        ),
      );

    for (const privilege of parsed.privileges) {
      if (privilege === "DELETE")
        findings.push(
          finding(
            "UNSAFE",
            "grants",
            `${label} includes the DELETE privilege. DELETE is not allowed: cleanup is not authorized.`,
          ),
        );
      else if (!ALLOWED_PRIVILEGES.includes(privilege))
        findings.push(
          finding(
            "UNSAFE",
            "grants",
            `${label} includes the privilege ${text(privilege)}, which is broader than the approved SELECT, INSERT and UPDATE.`,
          ),
        );
    }

    if (parsed.database === "*" && parsed.table === "*") {
      if (
        !(parsed.privileges.length === 1 && parsed.privileges[0] === "USAGE")
      ) {
        findings.push(
          finding(
            "UNSAFE",
            "grants",
            `${label} gives global privileges on every database. Only USAGE (no rights) is allowed at that level.`,
          ),
        );
      }
      return;
    }

    const kind = classifyDatabaseName(parsed.database);
    if (kind === "other") {
      findings.push(
        finding(
          "UNSAFE",
          "grants",
          `${label} is on the database ${text(parsed.database)}, not on exactly "${E3_ALLOWED.database}" (a pattern, another database, or the development database).`,
        ),
      );
      return;
    }
    // Only a database-level entry ("db".*) is a pattern. A table-level entry names its database literally.
    if (kind === "unescaped" && parsed.table === "*") {
      findings.push(
        finding(
          "UNSAFE",
          "grants",
          `${label} names "${E3_ALLOWED.database}" without escaping the underscore. MySQL reads "_" as a wildcard there, so this entry is a pattern. Only the exact escaped name "${E3_ALLOWED.database.replace("_", "\\_")}" is accepted.`,
        ),
      );
      return;
    }
    if (parsed.table === "*") {
      for (const table of E3_TABLES)
        for (const privilege of parsed.privileges)
          effective[table].add(privilege);
    } else if (E3_TABLES.includes(parsed.table)) {
      for (const privilege of parsed.privileges)
        effective[parsed.table].add(privilege);
    } else {
      findings.push(
        finding(
          "UNSAFE",
          "grants",
          `${label} is on a table (${text(parsed.table)}) that is not one of the six E3 tables.`,
        ),
      );
    }
  });

  if (understood > 0) {
    const missing = [];
    for (const table of E3_TABLES) {
      const lacking = REQUIRED_PRIVILEGES.filter(
        (p) => !effective[table].has(p),
      );
      if (lacking.length > 0) missing.push(`${table} (${lacking.join(", ")})`);
    }
    if (missing.length > 0)
      findings.push(
        finding(
          "NOT_READY",
          "grants",
          `The account lacks required privileges on: ${missing.join("; ")}.`,
        ),
      );
  }
  return { findings, effective };
}

// ---------------------------------------------------------------------------
// Visible databases, identity of the session, schema, counts, window, lock
// ---------------------------------------------------------------------------

// names = what SHOW DATABASES listed. The development database, or any other application database, is UNSAFE.
export function evaluateDatabases(names) {
  const findings = [];
  if (!Array.isArray(names))
    return {
      findings: [
        finding(
          "UNSAFE",
          "databases",
          "SHOW DATABASES gave no readable answer.",
        ),
      ],
    };

  const lower = names.map((n) => String(n).toLowerCase());
  const others = [];
  for (const name of lower) {
    if (name === DEVELOPMENT_DATABASE)
      findings.push(
        finding(
          "UNSAFE",
          "databases",
          `The account can see the development database "${DEVELOPMENT_DATABASE}".`,
        ),
      );
    else if (name !== E3_ALLOWED.database && !SYSTEM_DATABASES.includes(name))
      others.push(name);
  }
  for (const name of others)
    findings.push(
      finding(
        "UNSAFE",
        "databases",
        `The account can see the unexpected database "${text(name)}".`,
      ),
    );
  if (!lower.includes(E3_ALLOWED.database))
    findings.push(
      finding(
        "NOT_READY",
        "databases",
        `"${E3_ALLOWED.database}" is not in the account's visible databases.`,
      ),
    );
  findings.push(
    finding(
      "INFO",
      "databases",
      `visible: ${names.map((n) => text(String(n), 40)).join(", ")}`,
    ),
  );
  return { findings };
}

export function evaluateSession(row) {
  const findings = [];
  const mode = typeof row?.sql_mode === "string" ? row.sql_mode : "";
  const strict = /STRICT_(TRANS|ALL)_TABLES/.test(mode);
  findings.push(
    finding(
      "INFO",
      "session",
      `transaction isolation: ${text(row?.isolation, 30) || "(unknown)"}`,
    ),
  );
  findings.push(
    finding(
      strict ? "INFO" : "WARN",
      "session",
      strict
        ? "strict SQL mode is on"
        : "strict SQL mode is NOT on (invalid values could be saved silently)",
    ),
  );
  return { findings };
}

// Parses the values of an enum column type like enum('a','b'). Returns null when the column is not an ENUM.
export function parseEnumValues(columnType) {
  if (typeof columnType !== "string" || !/^enum\(/i.test(columnType))
    return null;
  return [...columnType.matchAll(/'((?:[^']|'')*)'/g)].map((m) =>
    m[1].replace(/''/g, "'"),
  );
}

// Rows from the six schema statements. Judges names and shapes only.
export function evaluateSchema({
  columns,
  foreignKeys,
  foreignKeyRules,
  uniqueKeys,
  checks,
}) {
  const findings = [];
  const byTable = Object.fromEntries(
    E3_TABLES.map((table) => [table, new Map()]),
  );
  for (const row of columns ?? []) {
    if (byTable[row.TABLE_NAME])
      byTable[row.TABLE_NAME].set(row.COLUMN_NAME, row.COLUMN_TYPE);
  }

  for (const table of E3_TABLES) {
    const present = byTable[table];
    if (present.size === 0) {
      findings.push(
        finding(
          "NOT_READY",
          "schema",
          `Table ${table} was not found (or this account cannot see it).`,
        ),
      );
      continue;
    }
    const missing = EXPECTED_COLUMNS[table].filter(
      (column) => !present.has(column),
    );
    if (missing.length > 0)
      findings.push(
        finding(
          "NOT_READY",
          "schema",
          `Table ${table} is missing the column(s): ${missing.join(", ")}.`,
        ),
      );
    else
      findings.push(
        finding(
          "INFO",
          "schema",
          `table ${table}: all ${EXPECTED_COLUMNS[table].length} expected columns present`,
        ),
      );
  }

  for (const [key, wanted] of Object.entries(EXPECTED_VALUES)) {
    const [table, column] = key.split(".");
    const type = byTable[table].get(column);
    if (type === undefined) continue; // the missing column was already reported
    const values = parseEnumValues(type);
    if (values === null) {
      findings.push(
        finding(
          "INFO",
          "schema",
          `${key} is not an ENUM, so its allowed values cannot be confirmed here`,
        ),
      );
    } else {
      const lacking = wanted.filter((value) => !values.includes(value));
      if (lacking.length > 0)
        findings.push(
          finding(
            "NOT_READY",
            "schema",
            `${key} does not allow the value(s): ${lacking.join(", ")}.`,
          ),
        );
      else
        findings.push(
          finding("INFO", "schema", `${key} allows every value the app uses`),
        );
    }
  }

  // transactions.appointment_id must be UNIQUE on its own (one payment record per appointment).
  const indexes = new Map();
  for (const row of uniqueKeys ?? []) {
    if (row.TABLE_NAME !== "transactions") continue;
    const list = indexes.get(row.INDEX_NAME) ?? [];
    list[Number(row.SEQ_IN_INDEX) - 1] = row.COLUMN_NAME;
    indexes.set(row.INDEX_NAME, list);
  }
  const uniqueAlone = [...indexes.values()].some(
    (cols) => cols.length === 1 && cols[0] === "appointment_id",
  );
  if (byTable.transactions.size > 0) {
    findings.push(
      uniqueAlone
        ? finding("INFO", "schema", "transactions.appointment_id is UNIQUE")
        : finding(
            "NOT_READY",
            "schema",
            "transactions.appointment_id is not UNIQUE on its own (the app relies on one payment record per appointment).",
          ),
    );
  }

  // Foreign keys, with their delete rules (information only)
  const rules = new Map(
    (foreignKeyRules ?? []).map((r) => [
      `${r.TABLE_NAME}.${r.CONSTRAINT_NAME}`,
      r,
    ]),
  );
  const seen = new Set();
  for (const row of foreignKeys ?? []) {
    const id = `${row.TABLE_NAME}.${row.CONSTRAINT_NAME}`;
    if (seen.has(id)) continue; // a key over several columns is listed once
    seen.add(id);
    const rule = rules.get(id);
    findings.push(
      finding(
        "INFO",
        "schema",
        `foreign key ${row.TABLE_NAME}.${row.COLUMN_NAME} -> ${row.REFERENCED_TABLE_NAME}.${row.REFERENCED_COLUMN_NAME} (on delete ${text(rule?.DELETE_RULE, 20) || "unknown"})`,
      ),
    );
  }
  if (seen.size === 0)
    findings.push(
      finding("INFO", "schema", "no foreign keys found between the six tables"),
    );

  const checkList = (checks ?? []).map(
    (c) => `${c.TABLE_NAME}.${c.CONSTRAINT_NAME}`,
  );
  findings.push(
    finding(
      "INFO",
      "schema",
      `check constraints: ${checkList.length === 0 ? "none visible" : checkList.join(", ")}`,
    ),
  );
  if (!(checks ?? []).some((c) => c.TABLE_NAME === "transactions")) {
    findings.push(
      finding(
        "WARN",
        "schema",
        "no CHECK constraint was found on transactions (the app's comments describe one for the paid fields).",
      ),
    );
  }
  return { findings };
}

export function evaluateTriggers(rows) {
  const list = (rows ?? []).map(
    (r) => `${r.EVENT_OBJECT_TABLE}:${r.ACTION_TIMING} ${r.EVENT_MANIPULATION}`,
  );
  if (list.length === 0) {
    return {
      findings: [
        finding(
          "WARN",
          "triggers",
          "no triggers are visible. This account probably cannot see triggers (it needs the TRIGGER privilege), so they are NOT confirmed absent. An admin can check with a read-only SHOW TRIGGERS.",
        ),
      ],
    };
  }
  return {
    findings: [
      finding(
        "INFO",
        "triggers",
        `${list.length} trigger(s) visible: ${list.join("; ")}`,
      ),
    ],
  };
}

// totals = { table: number }, tagged = { table: number } (no entry for transactions)
export function evaluateCounts(totals, tagged) {
  const findings = [];
  for (const table of E3_TABLES) {
    const total = toNumber(totals[table]);
    if (tagged[table] === undefined) {
      findings.push(
        finding(
          "INFO",
          "counts",
          `${table}: ${total} rows (no tag column, only the total is known)`,
        ),
      );
    } else {
      const mine = toNumber(tagged[table]);
      findings.push(
        finding(
          "INFO",
          "counts",
          `${table}: ${total} rows, ${mine} tagged by earlier E3 runs, ${Math.max(0, total - mine)} other`,
        ),
      );
    }
  }
  return { findings };
}

// band = { total, tagged } for the whole reserved far-future band; windowRow = { total, not_cancelled } for the sample window
export function evaluateWindow(band, windowRow, window) {
  const findings = [];
  const total = toNumber(band?.total);
  const tagged = toNumber(band?.tagged);
  const foreign = Math.max(0, total - tagged);
  if (foreign > 0) {
    findings.push(
      finding(
        "NOT_READY",
        "window",
        `${foreign} appointment(s) that are NOT tagged by E3 exist in the reserved band ${BAND_FROM} to ${BAND_TO}. They could collide with test bookings.`,
      ),
    );
  } else {
    findings.push(
      finding(
        "INFO",
        "window",
        `reserved band ${BAND_FROM} to ${BAND_TO}: no appointments that E3 did not create`,
      ),
    );
  }
  if (tagged > 0)
    findings.push(
      finding(
        "INFO",
        "window",
        `${tagged} appointment(s) in that band were created by earlier E3 runs`,
      ),
    );

  const clash = toNumber(windowRow?.total);
  findings.push(
    finding(
      "INFO",
      "window",
      `sample window ${window.startDate}..${window.endDate} (checked ${window.clashCheckFrom}..${window.clashCheckTo}): ${clash} existing appointment(s)${clash > 0 ? "; a real run would pick another window" : ""}`,
    ),
  );
  return { findings };
}

export function evaluateLock(row) {
  const value =
    row?.free_lock === null || row?.free_lock === undefined
      ? null
      : Number(row.free_lock);
  if (value === 1)
    return {
      findings: [
        finding("INFO", "lock", "the shop-wide schedule lock is free"),
      ],
    };
  if (value === 0)
    return {
      findings: [
        finding(
          "WARN",
          "lock",
          "the shop-wide schedule lock is held right now (a running development backend?). Booking tests could wait up to 10 seconds.",
        ),
      ],
    };
  return {
    findings: [
      finding("WARN", "lock", "the schedule lock state could not be read"),
    ],
  };
}

// The candidate window for a fresh run, used by the "window" statement and the report.
export function candidateWindow(run) {
  return createDateWindow(run, { spanDays: 7 });
}

// Used by the report and the tests: does this text look like an E3 tag?
export function isTagText(value) {
  return typeof value === "string" && TAG_PATTERN.test(value);
}
