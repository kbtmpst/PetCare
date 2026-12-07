// OFFLINE self-tests for e3/helpers/dbGate.js. No MySQL, no files, no password. They only feed TEXT to the gate.
// (This file mentions words like DELETE and DROP only as test data, to prove the gate refuses them.)
// Run:  node --test e3/dbGate.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  E3_TABLES,
  qualifiedTable,
  checkPoolIdentity,
  checkSql,
  assertSqlAllowed,
} from "./helpers/dbGate.js";

const allowed = (sql, options) => checkSql(sql, options).ok;
const refused = (sql, options) => !checkSql(sql, options).ok;

// ---- tables ----

test("only the six E3 tables can be named, fully qualified with the test database", () => {
  assert.deepEqual(
    [...E3_TABLES],
    ["users", "customers", "pets", "services", "appointments", "transactions"],
  );
  assert.equal(qualifiedTable("appointments"), "`petcare_test`.`appointments`");
  for (const bad of [
    "petcare.appointments",
    "appointments; DROP",
    "mysql.user",
    "",
    undefined,
    "Appointments",
    "appointments ",
  ]) {
    assert.throws(() => qualifiedTable(bad), /not a table/, String(bad));
  }
});

// ---- the pool identity ----

test("the pool identity must be exactly petcare_test and petcare_e3_test@localhost", () => {
  assert.deepEqual(
    checkPoolIdentity({
      db: "petcare_test",
      account: "petcare_e3_test@localhost",
    }),
    { ok: true, problems: [] },
  );
});

test("a pool pointing at the development database, or a different account, is refused", () => {
  const cases = [
    [{ db: "petcare", account: "petcare_e3_test@localhost" }, /"petcare"/],
    [
      { db: "petcare_test2", account: "petcare_e3_test@localhost" },
      /petcare_test2/,
    ],
    [{ db: null, account: "petcare_e3_test@localhost" }, /null/],
    [{ db: "petcare_test", account: "root@localhost" }, /root@localhost/],
    [{ db: "petcare_test", account: "petcare_e3_test@%" }, /@%/],
    [{ db: "petcare_test" }, /undefined/],
    [{}, /undefined/],
    [null, /undefined/],
    ["petcare_test", /undefined/],
  ];
  for (const [row, pattern] of cases) {
    const result = checkPoolIdentity(row);
    assert.equal(result.ok, false, JSON.stringify(row));
    assert.match(result.problems.join(" "), pattern);
  }
});

// ---- SQL that must be allowed ----

test("plain reads are allowed", () => {
  const reads = [
    "SELECT 1",
    "SELECT DATABASE() AS db, CURRENT_USER() AS account",
    "SELECT COUNT(*) AS total FROM `petcare_test`.`appointments` WHERE appointment_date BETWEEN ? AND ?",
    "SHOW GRANTS FOR CURRENT_USER()",
    "SHOW CREATE TABLE `petcare_test`.`pets`",
    "SELECT id FROM appointments WHERE id = ? FOR UPDATE",
    "select * from information_schema.tables where table_schema = 'petcare_test'",
    "SELECT 1;", // one trailing semicolon is fine
    "SELECT name FROM pets WHERE name = 'a;b'", // a semicolon inside a value is not a second statement
    "SELECT 'it''s' AS x",
    "SELECT 1 -- a comment\n",
    "SELECT /* a comment */ 1",
    "SELECT deleted_at, dropped FROM pets", // column names that merely contain the words
  ];
  for (const sql of reads) assert.equal(allowed(sql), true, sql);
});

test("SHOW CREATE is a read and allowed, but CREATE as a command is still refused", () => {
  assert.equal(allowed("SHOW CREATE TABLE `petcare_test`.`pets`"), true);
  assert.equal(allowed("SHOW CREATE TRIGGER some_trigger"), true);
  assert.equal(refused("CREATE TABLE x (a INT)"), true);
  assert.equal(refused("SELECT 1 FROM pets WHERE CREATE = 1"), true); // outside a SHOW the word stays forbidden
  assert.equal(refused("SHOW CREATE TABLE pets; CREATE TABLE x (a INT)"), true);
  assert.equal(refused("SHOW TABLES; DROP TABLE pets"), true);
});

test("a word inside quoted text is not mistaken for a command", () => {
  for (const sql of [
    "SELECT * FROM pets WHERE name = 'Drop'",
    "SELECT * FROM pets WHERE notes = 'DELETE FROM pets'",
    'SELECT * FROM pets WHERE notes = "TRUNCATE TABLE pets"',
    "SELECT * FROM pets WHERE notes = 'a\\'; DELETE FROM pets; --'",
    "SELECT `delete` FROM pets",
  ]) {
    assert.equal(allowed(sql), true, sql);
  }
});

test("INSERT and UPDATE are only allowed when writes are switched on", () => {
  const insert = "INSERT INTO `petcare_test`.`pets` (name) VALUES (?)";
  const update = "UPDATE `petcare_test`.`pets` SET name = ? WHERE id = ?";
  assert.equal(refused(insert), true);
  assert.equal(refused(update), true);
  assert.equal(allowed(insert, { allowWrites: true }), true);
  assert.equal(allowed(update, { allowWrites: true }), true);
  assert.equal(
    allowed("INSERT INTO pets (a) VALUES (1) ON DUPLICATE KEY UPDATE a = 2", {
      allowWrites: true,
    }),
    true,
  );
});

// ---- SQL that must be refused ----

test("DELETE, TRUNCATE, DROP, ALTER and friends are refused, even with writes on", () => {
  const bad = [
    "DELETE FROM pets",
    "DELETE FROM pets WHERE id = 1",
    "delete from pets where id = 1",
    "TRUNCATE TABLE pets",
    "DROP TABLE pets",
    "DROP DATABASE petcare_test",
    "ALTER TABLE pets ADD x INT",
    "CREATE TABLE x (a INT)",
    "CREATE USER x",
    "RENAME TABLE a TO b",
    "REPLACE INTO pets (id) VALUES (1)",
    "GRANT ALL ON *.* TO x",
    "REVOKE ALL ON *.* FROM x",
    "LOAD DATA INFILE 'x' INTO TABLE pets",
    "CALL some_procedure()",
    "KILL 5",
    "SHUTDOWN",
    "SELECT * FROM pets INTO OUTFILE '/tmp/x'",
    "SELECT * FROM pets INTO DUMPFILE '/tmp/x'",
    "USE petcare",
    "SET GLOBAL x = 1",
    "SET time_zone = '+00:00'",
    "BEGIN",
    "COMMIT",
    "START TRANSACTION",
    "WITH x AS (SELECT 1) DELETE FROM pets",
    "INSERT INTO pets SELECT * FROM pets; DELETE FROM pets",
  ];
  for (const sql of bad) {
    assert.equal(refused(sql), true, sql);
    assert.equal(
      refused(sql, { allowWrites: true }),
      true,
      `${sql} (writes on)`,
    );
  }
});

test("a forbidden word is refused even when the statement STARTS with an allowed word", () => {
  const bad = [
    "SELECT * FROM pets WHERE id IN (DELETE FROM pets)",
    "SELECT 1 FROM pets WHERE TRUNCATE",
    "UPDATE pets SET a = 1 WHERE id = 1 AND DROP",
    "INSERT INTO pets (a) VALUES (1) TRUNCATE",
    "SELECT 1 FROM pets WHERE ALTER = 1",
    "SELECT 1 FROM pets WHERE GRANT = 1",
    "SELECT 1 FROM pets WHERE LOAD = 1",
  ];
  for (const sql of bad) {
    assert.equal(refused(sql, { allowWrites: true }), true, sql);
    assert.match(
      checkSql(sql, { allowWrites: true }).problems.join(" "),
      /never allowed/,
      sql,
    );
  }
});

test("more than one statement is refused", () => {
  for (const sql of [
    "SELECT 1; SELECT 2",
    "SELECT 1;;",
    "SELECT 1; -- x\nSELECT 2",
    "SELECT 1;DELETE FROM pets",
  ]) {
    assert.equal(refused(sql), true, sql);
  }
  assert.match(
    checkSql("SELECT 1; SELECT 2").problems.join(" "),
    /one statement/,
  );
});

test("a command hidden in a comment that MySQL would run is refused", () => {
  for (const sql of [
    "SELECT 1 /*! ; DELETE FROM pets */",
    "SELECT /*!50000 1 */",
    "SELECT /*M! 1 */ 1",
    "SELECT /* ! */ 1 /*!DROP TABLE x*/",
  ]) {
    assert.equal(refused(sql), true, sql);
  }
  // an ordinary comment that mentions a command is just a comment
  assert.equal(allowed("SELECT 1 /* DELETE FROM pets */"), true);
  assert.equal(allowed("SELECT 1 -- DELETE FROM pets\n"), true);
  assert.equal(allowed("SELECT 1 # DELETE FROM pets\n"), true);
});

test("an UPDATE without a WHERE is refused", () => {
  assert.equal(
    refused("UPDATE pets SET name = 'x'", { allowWrites: true }),
    true,
  );
  assert.match(
    checkSql("UPDATE pets SET name = 'x'", { allowWrites: true }).problems.join(
      " ",
    ),
    /WHERE/,
  );
  assert.equal(
    refused("UPDATE pets SET name = 'WHERE'", { allowWrites: true }),
    true,
  ); // WHERE only inside a value does not count
  assert.equal(
    allowed("UPDATE pets SET name = 'x' WHERE id = 1", { allowWrites: true }),
    true,
  );
});

test("any reference to the development database 'petcare' is refused (the test database 'petcare_test' is fine)", () => {
  const bad = [
    "SELECT * FROM petcare.pets",
    "SELECT * FROM `petcare`.`pets`",
    "SELECT * FROM `petcare` . pets",
    "SELECT * FROM PETCARE.pets",
    "SELECT * FROM petcare_test.pets JOIN petcare.users ON 1=1",
  ];
  for (const sql of bad) {
    assert.equal(refused(sql), true, sql);
    assert.match(checkSql(sql).problems.join(" "), /development database/, sql);
  }
  assert.equal(
    refused("INSERT INTO petcare.pets (a) VALUES (1)", { allowWrites: true }),
    true,
  );
  for (const sql of [
    "SELECT * FROM petcare_test.pets",
    "SELECT * FROM `petcare_test`.`pets`",
    "SELECT 'petcare.pets'",
    "SELECT * FROM pets WHERE name = 'petcare.x'",
  ]) {
    assert.equal(allowed(sql), true, sql);
  }
});

test("unreadable text and non-text are refused", () => {
  for (const sql of [
    "",
    "   ",
    null,
    undefined,
    5,
    {},
    ["SELECT 1"],
    "SELECT 'unclosed",
    "SELECT `unclosed",
    "SELECT 1 /* never closed",
    ";",
    "-- only a comment",
  ]) {
    assert.equal(refused(sql), true, String(sql));
  }
});

test("a statement must START with an allowed word (leading space and comments do not hide it)", () => {
  assert.equal(allowed("   SELECT 1"), true);
  assert.equal(allowed("/* x */ SELECT 1"), true);
  assert.equal(refused("/* SELECT */ DELETE FROM pets"), true);
  assert.equal(refused("  DELETE FROM pets"), true);
  assert.equal(refused("(SELECT 1)"), true); // not starting with a keyword: refused (plain SELECT is all we need)
});

test("assertSqlAllowed throws a readable message for refused SQL and stays quiet for allowed SQL", () => {
  assert.doesNotThrow(() => assertSqlAllowed("SELECT 1"));
  assert.throws(
    () => assertSqlAllowed("DELETE FROM pets"),
    /E3 refused this SQL: .*DELETE/,
  );
  assert.throws(
    () => assertSqlAllowed("INSERT INTO pets (a) VALUES (1)"),
    /not allowed here/,
  );
  assert.doesNotThrow(() =>
    assertSqlAllowed("INSERT INTO pets (a) VALUES (1)", { allowWrites: true }),
  );
});

test("the gate never changes or runs anything: it returns plain results", () => {
  const result = checkSql("SELECT 1");
  assert.deepEqual(result, { ok: true, problems: [] });
  assert.equal(typeof checkSql("DELETE FROM pets").problems[0], "string");
});
