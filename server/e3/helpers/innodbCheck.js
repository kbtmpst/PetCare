// E3 INNODB CHECK (Batch C2): rollback-only tests are only trustworthy if the six tables use InnoDB (the MySQL engine that
// supports transactions). A MyISAM table would KEEP a "rolled-back" row. So the runner asks first, and only a clean answer
// lets the rollback-only tests run.
//
// The statement is one fixed read. The evaluation is pure: it only looks at the rows it is given.
import { E3_ALLOWED } from "./safetyGuard.js";
import { E3_TABLES, assertSqlAllowed } from "./dbGate.js";

export const ENGINE_SQL =
  "SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES " +
  `WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (${E3_TABLES.map(() => "?").join(", ")}) ORDER BY TABLE_NAME`;
export const ENGINE_PARAMS = Object.freeze([E3_ALLOWED.database, ...E3_TABLES]);

// rows: what ENGINE_SQL returned. Fails closed: a missing table, a missing engine or a non-array answer is "not ok".
export function evaluateEngines(rows) {
  if (!Array.isArray(rows))
    return {
      ok: false,
      engines: {},
      problems: ["The engine question gave no readable answer."],
    };
  const engines = {};
  for (const row of rows) {
    if (
      row !== null &&
      typeof row === "object" &&
      E3_TABLES.includes(row.TABLE_NAME)
    ) {
      engines[row.TABLE_NAME] =
        typeof row.ENGINE === "string" ? row.ENGINE : null;
    }
  }
  const problems = [];
  for (const table of E3_TABLES) {
    if (!(table in engines)) problems.push(`Table ${table} was not found.`);
    else if (engines[table] === null)
      problems.push(`Table ${table} has no readable engine.`);
    else if (engines[table].toUpperCase() !== "INNODB")
      problems.push(
        `Table ${table} uses ${engines[table].slice(0, 20)}, not InnoDB, so a rollback could not be trusted.`,
      );
  }
  return { ok: problems.length === 0, engines, problems };
}

// Asks the question on an open E3 connection (read-only) and evaluates it.
export async function readEngines(connection) {
  assertSqlAllowed(ENGINE_SQL);
  const [rows] = await connection.query(ENGINE_SQL, [...ENGINE_PARAMS]);
  return evaluateEngines(rows);
}
