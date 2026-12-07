// E3 DATABASE GATE: pure rules about WHICH SQL the E3 helper code is allowed to send, and which tables it may name.
//
// This file is PURE (Batch A): it opens no connection, reads no file and contains NO SQL queries of its own.
// It only looks at the text you hand it and answers with a list of problems (an empty list means "allowed").
// The actual preflight queries come in a later batch, and you review them before anything is run.
//
// What it refuses, always:
//   - DELETE, TRUNCATE, DROP, ALTER, CREATE, RENAME, REPLACE INTO, GRANT, REVOKE, LOAD, CALL, KILL, SHUTDOWN, ...
//   - more than one statement in one text ("...; DELETE ...")
//   - any statement that does not START with SELECT or SHOW (and INSERT or UPDATE, only when writes are allowed)
//   - an UPDATE without a WHERE
//   - any reference to the development database:  petcare.something  or  `petcare`.something
//   - "executable comments" (/*! ... */), because MySQL RUNS the text inside them
// Comments and quoted text are removed before the keywords are looked for, so a word inside a quoted value
// (for example a pet called 'Drop') is not mistaken for a command, and a command hidden in a comment is not missed.
import { E3_ALLOWED } from "./safetyGuard.js";

// The only tables the E3 helper code may name.
export const E3_TABLES = Object.freeze([
  "users",
  "customers",
  "pets",
  "services",
  "appointments",
  "transactions",
]);

// "appointments" -> `petcare_test`.`appointments`. Fully qualified, so even a wrong default database could not
// redirect it to the development database.
export function qualifiedTable(name) {
  if (!E3_TABLES.includes(name))
    throw new Error(
      `"${String(name).slice(0, 30)}" is not a table the E3 tests may use.`,
    );
  return `\`${E3_ALLOWED.database}\`.\`${name}\``;
}

// row = what the app's OWN pool says about itself: { db: DATABASE(), account: CURRENT_USER() }.
// (The query that asks this is written and reviewed in a later batch.) Returns { ok, problems }.
export function checkPoolIdentity(row) {
  const problems = [];
  const r = row !== null && typeof row === "object" ? row : {};
  const show = (value) =>
    typeof value === "string"
      ? JSON.stringify(value.slice(0, 40))
      : `(${value === null ? "null" : typeof value})`;

  if (r.db !== E3_ALLOWED.database)
    problems.push(
      `The app's pool is connected to ${show(r.db)}, not "${E3_ALLOWED.database}".`,
    );
  if (r.account !== E3_ALLOWED.account)
    problems.push(
      `The app's pool is logged in as ${show(r.account)}, not "${E3_ALLOWED.account}".`,
    );
  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------------------
// Reading the SQL text
// ---------------------------------------------------------------------------

// Walks through the text once. Returns:
//   code:        the SQL with comments removed, quoted values replaced by '' and `names` replaced by `x`
//   identifiers: the same, but `names` kept (used to find a reference to the development database)
//   problems:    things that make the text unreadable (an unterminated quote or comment)
function readSql(sql) {
  let code = "";
  let identifiers = "";
  const problems = [];
  let i = 0;

  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];

    if (
      (c === "-" &&
        next === "-" &&
        (sql[i + 2] === undefined || /\s/.test(sql[i + 2]))) ||
      c === "#"
    ) {
      while (i < sql.length && sql[i] !== "\n") i += 1; // a line comment
      code += " ";
      identifiers += " ";
    } else if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) {
        problems.push("A comment is not closed.");
        i = sql.length;
      } else {
        i = end + 2;
      }
      code += " ";
      identifiers += " ";
    } else if (c === "'" || c === '"') {
      let closed = false;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "\\")
          i += 2; // an escaped character
        else if (sql[i] === c && sql[i + 1] === c)
          i += 2; // a doubled quote inside the text
        else if (sql[i] === c) {
          closed = true;
          i += 1;
          break;
        } else i += 1;
      }
      if (!closed) problems.push("A quoted value is not closed.");
      code += "''";
      identifiers += "''";
    } else if (c === "`") {
      let name = "";
      let closed = false;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "`" && sql[i + 1] === "`") {
          name += "`";
          i += 2;
        } else if (sql[i] === "`") {
          closed = true;
          i += 1;
          break;
        } else {
          name += sql[i];
          i += 1;
        }
      }
      if (!closed) problems.push("A `name` is not closed.");
      code += "`x`";
      identifiers += `\`${name}\``;
    } else {
      code += c;
      identifiers += c;
      i += 1;
    }
  }
  return { code, identifiers, problems };
}

const READ_STATEMENTS = ["SELECT", "SHOW"];
const WRITE_STATEMENTS = ["INSERT", "UPDATE"];

// Words that are never allowed anywhere in a statement (checked after comments and quoted values are removed).
const FORBIDDEN = [
  [/\bDELETE\b/i, "DELETE"],
  [/\bTRUNCATE\b/i, "TRUNCATE"],
  [/\bDROP\b/i, "DROP"],
  [/\bALTER\b/i, "ALTER"],
  [/\bCREATE\b/i, "CREATE"],
  [/\bRENAME\b/i, "RENAME"],
  [/\bREPLACE\s+INTO\b/i, "REPLACE INTO"],
  [/\bGRANT\b/i, "GRANT"],
  [/\bREVOKE\b/i, "REVOKE"],
  [/\bLOAD\b/i, "LOAD"],
  [/\bCALL\b/i, "CALL"],
  [/\bKILL\b/i, "KILL"],
  [/\bSHUTDOWN\b/i, "SHUTDOWN"],
  [/\bINTO\s+(OUTFILE|DUMPFILE)\b/i, "INTO OUTFILE"],
];

// Is this SQL text allowed? { allowWrites } lets INSERT and UPDATE through (a later batch, for the fixtures).
// Returns { ok, problems }. It never throws and never changes anything.
export function checkSql(sql, { allowWrites = false } = {}) {
  const problems = [];
  if (typeof sql !== "string" || sql.trim() === "")
    return { ok: false, problems: ["The SQL text is empty."] };

  // MySQL executes the text inside /*! ... */ comments, so they could hide a command. Refuse them outright.
  if (/\/\*\s*M?!/.test(sql))
    problems.push("Executable comments (/*! ... */) are not allowed.");

  const { code, identifiers, problems: readProblems } = readSql(sql);
  problems.push(...readProblems);

  let text = code.trim();
  if (text.endsWith(";")) text = text.slice(0, -1).trim();
  if (text.includes(";"))
    problems.push("Only one statement at a time is allowed.");

  const first = /^[A-Za-z]+/.exec(text)?.[0].toUpperCase() ?? "";
  const allowedFirst = allowWrites
    ? [...READ_STATEMENTS, ...WRITE_STATEMENTS]
    : READ_STATEMENTS;
  if (!allowedFirst.includes(first)) {
    problems.push(
      `A statement starting with ${first === "" ? "(nothing readable)" : first} is not allowed here (allowed: ${allowedFirst.join(", ")}).`,
    );
  }

  for (const [pattern, label] of FORBIDDEN) {
    // "SHOW CREATE TABLE ..." only READS the table's definition, so the word CREATE is fine inside a SHOW.
    if (label === "CREATE" && first === "SHOW") continue;
    if (pattern.test(text)) problems.push(`${label} is never allowed.`);
  }
  if (first === "UPDATE" && !/\bWHERE\b/i.test(text))
    problems.push("An UPDATE needs a WHERE.");

  // The development database is called "petcare" (the test database "petcare_test" is a different word).
  if (/(^|[^\w$])`?petcare`?\s*\./i.test(identifiers))
    problems.push('The SQL refers to the development database "petcare".');

  return { ok: problems.length === 0, problems };
}

// The same check, but it throws, so a helper can simply call it right before sending a statement.
export function assertSqlAllowed(sql, options) {
  const result = checkSql(sql, options);
  if (!result.ok)
    throw new Error(`E3 refused this SQL: ${result.problems.join(" ")}`);
}
