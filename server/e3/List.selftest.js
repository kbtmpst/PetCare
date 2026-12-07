// OFFLINE self-tests for `node e3/run.js --list`, e3/helpers/e3Files.js, and the rules the new C1 files must keep.
// No MySQL, no password, no server/.env. (--list is run as a real child process; it must work with no terminal at all.)
// Run:  node --test e3/list.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findTestFiles, TEST_FILE_PATTERN } from "./helpers/e3Files.js";

const serverFolder = fileURLToPath(new URL("..", import.meta.url));
const read = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const codeOnly = (path) =>
  read(path)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

function runRunner(args, extraEnvironment = {}) {
  const environment = { ...process.env };
  for (const name of Object.keys(environment))
    if (/^(DB_|JWT_|E3_|BCRYPT_)/.test(name)) delete environment[name];
  const result = spawnSync(process.execPath, ["e3/run.js", ...args], {
    cwd: serverFolder,
    env: { ...environment, ...extraEnvironment },
    encoding: "utf8",
    timeout: 30000,
    input: "",
  });
  return { status: result.status, text: `${result.stdout}\n${result.stderr}` };
}

// ---- the lister ----

test("findTestFiles keeps only <name>.e3.js, sorted, and never looks inside a file", () => {
  const names = [
    "zeta.e3.js",
    "alpha.e3.js",
    "alpha.selftest.js",
    "run.js",
    "README.md",
    "helpers",
    "x.e3.js.bak",
    "My-Test.e3.js",
    "bad name.e3.js",
    ".e3.js",
    "Beta2.e3.js",
    5,
    null,
  ];
  assert.deepEqual(findTestFiles("/anywhere", { readDirectory: () => names }), [
    "Beta2.e3.js",
    "alpha.e3.js",
    "zeta.e3.js",
  ]);
  assert.equal(TEST_FILE_PATTERN.test("a.e3.js"), true);
  assert.equal(TEST_FILE_PATTERN.test("a.e3.mjs"), false);
});

test("findTestFiles on a real folder lists names only (the files are not opened or imported)", () => {
  const folder = mkdtempSync(join(tmpdir(), "e3-list-"));
  try {
    // this file would throw if it were ever imported or executed
    writeFileSync(join(folder, "boom.e3.js"), 'throw new Error("IMPORTED");\n');
    writeFileSync(join(folder, "other.js"), "x");
    assert.deepEqual(findTestFiles(folder), ["boom.e3.js"]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("every name the real lister finds in the e3 folder follows the *.e3.js rule", () => {
  for (const name of findTestFiles()) assert.match(name, TEST_FILE_PATTERN);
});

// ---- the command ----

test("--list works with no terminal, prints names only, and says nothing was connected, asked for or read", () => {
  const { status, text } = runRunner(["--list"]);
  assert.equal(status, 0);
  assert.match(
    text,
    /E3 integration test files \(names only; nothing was imported, connected to or run\)/,
  );
  assert.match(
    text,
    /No MySQL connection was made, no password was asked for and server\/\.env was not read\./,
  );
  assert.match(text, /node e3\/run\.js --run/);
  for (const forbidden of [
    /Safety checks passed/,
    /Connecting to MySQL/,
    /Password for/,
    /REFUSED/,
    /Unexpected problem/,
    /config\/env\.js/,
  ])
    assert.doesNotMatch(text, forbidden);
});

test("--list is strictly offline: it ignores the environment completely (even a polluted one) and prints none of it", () => {
  const { status, text } = runRunner(["--list"], {
    DB_NAME: "petcare",
    DB_USER: "root",
    DB_PASSWORD: "S3cr3t-LIST-SENTINEL",
    DB_HOST: "db.example.com",
  });
  assert.equal(status, 0);
  assert.equal(text.includes("S3cr3t-LIST-SENTINEL"), false);
  assert.equal(text.includes("db.example.com"), false);
});

test("--list cannot be combined with another mode, and --show-ddl still needs --preflight", () => {
  for (const args of [
    ["--list", "--check-only"],
    ["--list", "--verify-only"],
    ["--list", "--preflight"],
    ["--check-only", "--list"],
  ]) {
    const { status, text } = runRunner(args);
    assert.equal(status, 2, args.join(" "));
    assert.match(text, /Choose only one/);
  }
  assert.equal(runRunner(["--list", "--show-ddl"]).status, 2);
});

test("--help lists --list and --run, and says only the rollback-only Tier 1 tests exist", () => {
  const { text } = runRunner(["--help"]);
  assert.match(text, /--list /);
  assert.match(text, /--run /);
  assert.match(text, /Only the rollback-only Tier 1 tests exist/);
});

test("--run without a real terminal stops BEFORE a password prompt or any connection", () => {
  const { status, text } = runRunner(["--run"]);
  assert.equal(status, 1);
  assert.match(text, /needs a real terminal/);
  assert.match(text, /Nothing was connected/);
  assert.doesNotMatch(text, /Connecting to MySQL/);
  for (const args of [
    ["--run", "--list"],
    ["--run", "--preflight"],
    ["--run", "--check-only"],
    ["--run", "--show-ddl"],
  ])
    assert.equal(runRunner(args).status, 2, args.join(" "));
});

test("ORDER (run.js source): the --list answer comes BEFORE any settings, environment, isolation, prompt or connection", () => {
  const source = read("run.js").replace(/\/\/.*$/gm, "");
  const listAt = source.indexOf('if (options.mode === "--list")');
  assert.notEqual(listAt, -1);
  for (const later of [
    "buildE3Settings({",
    "checkE3Settings(settings",
    "checkShellEnvironment(",
    "installNoDotenvIsolation()",
    "applyE3Environment(settings)",
    "askHidden(",
    "runPreflightFlow({",
    "verifyDatabaseIdentity(settings)",
  ]) {
    assert.ok(
      listAt < source.indexOf(later),
      `--list must come before ${later}`,
    );
  }
  const block = source.slice(
    listAt,
    source.indexOf("const settings = buildE3Settings"),
  );
  for (const forbidden of [
    /process\.env/,
    /process\.stdin/,
    /askHidden/,
    /loadConfigAfterChecks/,
    /import\(/,
    /settings/,
    /openConnection|createConnection|mysql2|\.query\(/,
  ])
    assert.doesNotMatch(block, forbidden);
});

// ---- the rules the new C1 files must keep ----

const C1_FILES = [
  "helpers/e3Test.js",
  "helpers/e3Db.js",
  "helpers/fixtures.js",
  "helpers/e3Files.js",
];

test("the C1 files import only what they are meant to import (no MySQL package, no application code, no dotenv)", () => {
  const importsOf = (path) =>
    [
      ...codeOnly(path).matchAll(
        /^\s*import\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm,
      ),
    ].map((m) => m[1]);
  assert.deepEqual(importsOf("helpers/e3Test.js"), []);
  assert.deepEqual(importsOf("helpers/e3Db.js"), [
    "./dbGate.js",
    "./runContext.js",
    "./preflightQueries.js",
  ]);
  assert.deepEqual(importsOf("helpers/fixtures.js"), ["./runContext.js"]);
  assert.deepEqual(importsOf("helpers/e3Files.js"), ["node:fs", "node:url"]);
});

test("the C1 files do not use MySQL, child processes, dotenv, the network, process.env, or application code", () => {
  for (const file of C1_FILES) {
    const code = codeOnly(file);
    for (const pattern of [
      /mysql2/,
      /\bcreateConnection\b/,
      /\bcreatePool\b/,
      /child_process/,
      /dotenv/,
      /\bfetch\(/,
      /node:(?:http|https|net)/,
      /process\.env/,
      /process\.stdin/,
      /src\/(?:config|data|business|routes|controllers)/,
      /import\(/,
    ]) {
      assert.doesNotMatch(code, pattern, `${file} must not match ${pattern}`);
    }
  }
});

test("only e3Files.js touches the file system, and it only lists names (no read, write or delete calls)", () => {
  for (const file of C1_FILES.filter((f) => f !== "helpers/e3Files.js"))
    assert.doesNotMatch(codeOnly(file), /node:fs|["']fs["']/, file);
  const code = codeOnly("helpers/e3Files.js");
  assert.match(code, /readdirSync/);
  for (const pattern of [
    /readFile/,
    /writeFile/,
    /appendFile/,
    /unlink/,
    /\brm(?:Sync)?\(/,
    /mkdir/,
    /rename/,
    /copyFile/,
    /createWriteStream/,
    /createReadStream/,
    /\bopen(?:Sync)?\(/,
  ])
    assert.doesNotMatch(code, pattern);
});

test("the C1 files contain no UPDATE, DELETE, DDL or COMMIT statement; the only writes are the helper-built INSERT and the two transaction texts", () => {
  for (const file of C1_FILES) {
    const code = codeOnly(file);
    for (const pattern of [
      /["'`]\s*(?:UPDATE|DELETE|REPLACE|TRUNCATE|DROP|ALTER|CREATE|GRANT|SET|USE)\s/,
      /query\(\s*["'`]COMMIT/i,
      /\.execute\(/,
      /\bON DUPLICATE KEY\b/i,
      /\bLOCK TABLES\b/i,
    ]) {
      assert.doesNotMatch(code, pattern, `${file} must not match ${pattern}`);
    }
  }
  const db = codeOnly("helpers/e3Db.js");
  assert.equal((db.match(/INSERT INTO \$\{qualifiedTable/g) ?? []).length, 1); // one place builds an INSERT
  assert.match(db, /START_TRANSACTION_SQL = "START TRANSACTION"/);
});

test("e3Db.js sends statements only through connection.query, and only after a check", () => {
  const code = codeOnly("helpers/e3Db.js");
  const calls = [...code.matchAll(/connection\.query\(([^)]*)\)/g)].map(
    (m) => m[1].trim().split(",")[0],
  );
  assert.deepEqual(calls.sort(), [
    "END_TRANSACTION_SQL",
    "START_TRANSACTION_SQL",
    "sql",
    "sql",
    "sql",
  ]); // select, insert, read-back
  assert.equal((code.match(/assertSqlAllowed\(sql/g) ?? []).length, 2); // insert and read-back
  assert.match(code, /checkSelect\(sql, params\)/);
});

test("no C1 file was named so that npm test would find it, and C1 added no *.e3.js test file", () => {
  assert.deepEqual(
    findTestFiles().filter((n) => /^(e3Test|e3Db|fixtures|list)\./.test(n)),
    [],
  );
});
