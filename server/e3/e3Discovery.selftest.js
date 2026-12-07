// OFFLINE self-tests that look at the E3 FILES themselves (their names, folders and imports). No MySQL, no password,
// no server/.env. They prove, as far as a test can:
//   1. `npm test` (which is `node --test`) cannot discover anything inside server/e3/;
//   2. every future E3 test file (*.e3.js) must start with the runner guard;
//   3. the Batch A helper files only import what they are meant to import: no MySQL, no file access, no child
//      processes, no dotenv, no application code, no SQL that deletes.
// Run:  node --test e3/e3Discovery.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const E3_DIR = fileURLToPath(new URL("./", import.meta.url));
const SERVER_DIR = fileURLToPath(new URL("../", import.meta.url));
const norm = (path) => path.replace(/\\/g, "/");

function listFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) found.push(...listFiles(full));
    else found.push(full);
  }
  return found;
}
const allFiles = listFiles(E3_DIR).map((file) =>
  norm(relative(SERVER_DIR, file)),
); // e.g. "e3/run.js"
const read = (serverPath) =>
  readFileSync(join(SERVER_DIR, serverPath), "utf8").replace(/\r\n/g, "\n");

// Node's DEFAULT test-file patterns for `node --test` (when no file is named), written out as plain rules:
//   **/*.test.?(c|m)js   **/*-test.?(c|m)js   **/*_test.?(c|m)js   **/test-*.?(c|m)js   **/test.?(c|m)js
//   **/test/**/*.?(c|m)js        (anything inside a folder called "test")
// Folders called node_modules are skipped by Node.
function nodeWouldDiscover(serverPath) {
  const parts = norm(serverPath).split("/");
  if (parts.includes("node_modules")) return false;
  const name = parts[parts.length - 1];
  const ext = "\\.(?:c|m)?js";
  const byName =
    new RegExp(`^.+\\.test${ext}$`).test(name) ||
    new RegExp(`^.+-test${ext}$`).test(name) ||
    new RegExp(`^.+_test${ext}$`).test(name) ||
    new RegExp(`^test-.+${ext}$`).test(name) ||
    new RegExp(`^test${ext}$`).test(name);
  const inTestFolder =
    parts.slice(0, -1).includes("test") && new RegExp(`${ext}$`).test(name);
  return byName || inTestFolder;
}

// Imports of a source file, in order, comments ignored: [{ path, sideEffectOnly }].
function importsOf(serverPath) {
  const code = read(serverPath)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  const found = [];
  for (const match of code.matchAll(
    /^\s*import\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm,
  )) {
    found.push({ path: match[1], sideEffectOnly: !/\bfrom\b/.test(match[0]) });
  }
  return found;
}

// ---- 1. npm test cannot find E3 files ----

test("the rule that imitates Node's file discovery recognises the files it should (so the checks below mean something)", () => {
  for (const yes of [
    "a.test.js",
    "x/y/a.test.mjs",
    "a-test.js",
    "a_test.cjs",
    "test-a.js",
    "test.js",
    "test/helpers/x.js",
    "a/test/b/c.mjs",
  ]) {
    assert.equal(nodeWouldDiscover(yes), true, yes);
  }
  for (const no of [
    "e3/run.js",
    "e3/appointments.e3.js",
    "e3/safetyGuard.selftest.js",
    "e3/helpers/dbGate.js",
    "tests/helpers/x.txt",
    "node_modules/a/x.test.js",
  ]) {
    assert.equal(nodeWouldDiscover(no), false, no);
  }
});

test("npm test is plain `node --test`, so Node's default discovery rules are the ones that apply", () => {
  const scripts = JSON.parse(read("package.json")).scripts;
  assert.equal(scripts.test, "node --test");
});

test("NO file under server/e3/ matches Node's default test-file discovery", () => {
  assert.ok(allFiles.length >= 8, "the E3 folder should hold its files");
  const discovered = allFiles.filter(nodeWouldDiscover);
  assert.deepEqual(discovered, []);
});

test("there is no folder called test or tests inside server/e3/", () => {
  for (const file of allFiles) {
    const folders = file.split("/").slice(0, -1);
    assert.equal(
      folders.includes("test") || folders.includes("tests"),
      false,
      file,
    );
  }
});

test("the E3 self-test files are named *.selftest.js and the E3 integration files will be named *.e3.js (neither is discovered)", () => {
  for (const file of allFiles.filter(
    (f) =>
      f.endsWith(".js") && !f.startsWith("e3/helpers/") && f !== "e3/run.js",
  )) {
    assert.match(file, /^e3\/[A-Za-z0-9]+(\.selftest|\.e3)\.js$/, file);
  }
});

// ---- 2. every E3 integration file starts with the guard ----

test("every E3 integration file (*.e3.js) starts with the runner guard before ANY other import (none exist in Batch A, so this passes with zero files)", () => {
  const files = allFiles.filter((file) => file.endsWith(".e3.js"));
  for (const file of files) {
    const imports = importsOf(file);
    assert.ok(imports.length > 0, file);
    assert.equal(
      imports[0].path,
      "./helpers/requireE3Runner.js",
      `${file}: the first import must be the guard`,
    );
    assert.equal(imports[0].sideEffectOnly, true, file);
    assert.equal(
      read(file)
        .split("\n")
        .filter(
          (line) => line.trim() !== "" && !line.trim().startsWith("//"),
        )[0]
        .trim(),
      'import "./helpers/requireE3Runner.js";',
      `${file}: the guard must be the first line of code`,
    );
  }
});

// ---- 3. what the Batch A files may import ----

const BATCH_A_IMPORTS = {
  "e3/helpers/runContext.js": ["node:crypto"],
  "e3/helpers/e3Guard.js": ["./safetyGuard.js", "./runContext.js"],
  "e3/helpers/requireE3Runner.js": ["./e3Guard.js"],
  "e3/helpers/dbGate.js": ["./safetyGuard.js"],
};

test("the Batch A helper files import exactly what they are meant to, nothing else", () => {
  for (const [file, expected] of Object.entries(BATCH_A_IMPORTS)) {
    assert.deepEqual(
      importsOf(file).map((i) => i.path),
      expected,
      file,
    );
  }
});

test("the Batch A helper files do not use MySQL, files, child processes, dotenv, the network or application code", () => {
  const forbidden = [
    /mysql2/,
    /\bcreateConnection\b/,
    /\bcreatePool\b/,
    /\breadFile(?:Sync)?\b/,
    /\bwriteFile(?:Sync)?\b/,
    /\bappendFile(?:Sync)?\b/,
    /\bunlink(?:Sync)?\b/,
    /\brm(?:Sync)?\(/,
    /node:fs|["']fs["']/,
    /child_process|(?<![.\w])spawn(?:Sync)?\(|(?<![.\w])exec(?:Sync|File|FileSync)?\(/, // (a regular expression's own .exec( is fine)
    /dotenv/,
    /\bfetch\(/,
    /node:(?:http|https|net)/,
    /\bprocess\.stdin\b/,
    /src\/(?:config|data|business|routes|controllers)/,
  ];
  for (const file of Object.keys(BATCH_A_IMPORTS)) {
    const code = read(file)
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    for (const pattern of forbidden)
      assert.doesNotMatch(code, pattern, `${file} must not use ${pattern}`);
  }
});

test("the Batch A helpers never read process.env directly; the guard only looks at DB_NAME, DB_USER and DB_PASSWORD it is handed", () => {
  for (const file of Object.keys(BATCH_A_IMPORTS)) {
    const code = read(file)
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    const reads = [...code.matchAll(/process\.env(?:\.([A-Z_]+)|\[)/g)].map(
      (m) => m[1] ?? "[computed]",
    );
    assert.deepEqual(reads, [], file); // none of them reads process.env directly (e3Guard.js takes env as a parameter)
  }
  const guard = read("e3/helpers/e3Guard.js");
  assert.match(guard, /env\.DB_NAME/);
  assert.match(guard, /env\.DB_USER/);
  assert.match(guard, /env\.DB_PASSWORD/);
  assert.doesNotMatch(guard, /process\.env\./); // it never reads another variable directly
});

test("no E3 file except the self-tests and the SQL gate contains a statement that deletes or changes structure", () => {
  const dangerous = [
    /\bDELETE\s+FROM\b/i,
    /\bTRUNCATE\s+TABLE\b/i,
    /\bDROP\s+(?:TABLE|DATABASE|SCHEMA|USER)\b/i,
    /\bALTER\s+(?:TABLE|USER)\b/i,
    /\bCREATE\s+(?:TABLE|DATABASE|USER)\b/i,
    /\bGRANT\s+\w/i,
  ];
  const files = allFiles.filter(
    (file) =>
      file.endsWith(".js") &&
      !file.endsWith(".selftest.js") &&
      file !== "e3/helpers/dbGate.js",
  );
  assert.ok(files.length >= 5);
  for (const file of files) {
    for (const pattern of dangerous)
      assert.doesNotMatch(read(file), pattern, `${file} contains ${pattern}`);
  }
});

test("the Batch A helper files contain no SQL queries at all (the preflight queries come in a later batch, after your review)", () => {
  for (const file of Object.keys(BATCH_A_IMPORTS)) {
    const code = read(file)
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    assert.doesNotMatch(
      code,
      /["'`]\s*(?:SELECT|INSERT|UPDATE|SHOW)\s/i,
      `${file} must not hold a SQL query`,
    );
    assert.doesNotMatch(
      code,
      /\.query\(|\.execute\(/,
      `${file} must not run a query`,
    );
  }
});

test("the existing Step 1 files are the ones the README describes (run.js, safetyGuard.js, e3Environment.js are still there)", () => {
  for (const file of [
    "e3/run.js",
    "e3/helpers/safetyGuard.js",
    "e3/helpers/e3Environment.js",
    "e3/safetyGuard.selftest.js",
    "e3/README.md",
  ]) {
    assert.ok(allFiles.includes(file), file);
  }
});
