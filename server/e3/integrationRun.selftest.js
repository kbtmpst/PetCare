// OFFLINE self-tests for the `--run` flow (e3/helpers/integrationRun.js) and the --run part of e3/run.js.
// Everything is a FAKE: the terminal, the password prompt, the connection, the preflight and the test files.
// No MySQL, no real prompt, no server/.env.
// Run:  node --test e3/integrationRun.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildE3Settings } from "./helpers/e3Environment.js";
import { createRunContext } from "./helpers/runContext.js";
import { RUNNER_FLAG } from "./helpers/e3Guard.js";
import { E3_TABLES } from "./helpers/dbGate.js";
import { ENGINE_SQL } from "./helpers/innodbCheck.js";
import {
  runIntegrationFlow,
  defaultImportFile,
} from "./helpers/integrationRun.js";

const read = (path) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const codeOnly = (path) =>
  read(path)
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
const PASSWORD = "S3cr3t-RUNFLOW-SENTINEL";
const run = createRunContext({
  now: new Date("2026-12-01T00:00:00Z"),
  random: () => "a1b2c3",
});

// Builds a complete set of fakes. "calls" records the order of the important steps.
function fixture({
  preflightVerdict = "PASSED",
  engine = "InnoDB",
  files = ["fake.e3.js"],
  tests,
  importError,
} = {}) {
  const calls = [];
  const lines = [];
  const holder = {};
  let ended = 0;
  const connection = {
    async query(sql) {
      calls.push("query");
      if (sql === ENGINE_SQL)
        return [E3_TABLES.map((t) => ({ TABLE_NAME: t, ENGINE: engine }))];
      throw new Error(`unexpected SQL in the flow test: ${sql}`);
    },
    async end() {
      ended += 1;
    },
  };
  const registerFake =
    tests ??
    ((registry) => {
      registry.define({
        id: "fake.rolled",
        title: "fake rolled-back test",
        tier: "rolled-back",
        requires: ["db", "rollback-safe"],
        run: async () => calls.push("test:rolled"),
      });
      registry.define({
        id: "fake.committed",
        title: "fake committed test",
        tier: "committed",
        requires: ["db"],
        run: async () => calls.push("test:committed"),
      });
    });
  const options = {
    settings: buildE3Settings(),
    run,
    holder,
    log: (line) => lines.push(line),
    isTerminal: () => true,
    prompt: async () => {
      calls.push("prompt");
      return PASSWORD;
    },
    openConn: async (given) => {
      calls.push("connect");
      assert.equal(given.password, PASSWORD);
      return connection;
    },
    preflight: async ({ settings }) => {
      calls.push("preflight");
      assert.equal(settings.password, PASSWORD);
      return preflightVerdict === "PASSED"
        ? {
            verdict: "PASSED",
            findings: [{ level: "INFO", area: "identity", message: "ok" }],
            identity: { database: "petcare_test" },
          }
        : {
            verdict: preflightVerdict,
            findings: [{ level: "UNSAFE", area: "grants", message: "bad" }],
            identity: { database: "petcare_test" },
          };
    },
    findFiles: () => files,
    importFile: async (name) => {
      calls.push(`import:${name}`);
      if (importError) throw importError;
      return { register: registerFake };
    },
  };
  return { options, calls, lines, holder, connection, ended: () => ended };
}
const text = (f) => f.lines.join("\n");

// ---------------------------------------------------------------------------

test("the order: terminal, password, connect, preflight, (guard activation), load files, run the tests; connection closed; password cleared", async () => {
  const f = fixture();
  const outcome = await runIntegrationFlow(f.options);
  assert.equal(outcome.verdict, "PASSED"); // the rolled-back test passed; the committed one was skipped
  assert.deepEqual(f.calls, [
    "prompt",
    "connect",
    "preflight",
    "query",
    "import:fake.e3.js",
    "test:rolled",
  ]);
  assert.equal(f.ended(), 1);
  assert.equal(f.options.settings.password, "");
  assert.equal(
    Object.prototype.hasOwnProperty.call(f.holder, RUNNER_FLAG),
    true,
  ); // activated, but only after the preflight and the engine check
});

test("a run where the enabled test passes is PASSED; the committed tier is SKIPPED with its reason, never run", async () => {
  const f = fixture({
    tests: (registry) => {
      registry.define({
        id: "fake.rolled",
        title: "t",
        tier: "rolled-back",
        requires: ["db", "rollback-safe"],
        run: async () => {},
      });
      registry.define({
        id: "fake.committed",
        title: "t",
        tier: "committed",
        requires: ["db"],
        run: async () => assert.fail("a committed test must never run"),
      });
    },
  });
  const outcome = await runIntegrationFlow(f.options);
  assert.equal(outcome.verdict, "PASSED");
  assert.match(text(f), /\[PASS\] fake\.rolled/);
  assert.match(
    text(f),
    /\[SKIP\] fake\.committed \(committed\): tier "committed" was not enabled for this run/,
  );
  assert.match(
    text(f),
    /Executed: 1 \(passed 1, failed 0\)\. Skipped: 1\. Registered: 2\./,
  );
  assert.match(text(f), /Nothing is saved: every test ends in ROLLBACK/);
});

test("no real terminal: refused before any prompt or connection", async () => {
  const f = fixture();
  const outcome = await runIntegrationFlow({
    ...f.options,
    isTerminal: () => false,
  });
  assert.match(outcome.refused, /needs a real terminal/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.options.settings.password, "");
});

test("an unacceptable password is refused before connecting, and the password is cleared", async () => {
  const f = fixture();
  const outcome = await runIntegrationFlow({
    ...f.options,
    prompt: async () => "",
  });
  assert.match(outcome.refused, /password was not accepted/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.options.settings.password, "");
});

test("a preflight that does not PASS aborts: no engine check, no guard activation, no test file loaded, no test run", async () => {
  for (const verdict of ["UNSAFE", "NOT_READY"]) {
    const f = fixture({ preflightVerdict: verdict });
    const outcome = await runIntegrationFlow(f.options);
    assert.equal(outcome.verdict, "ABORTED", verdict);
    assert.deepEqual(f.calls, ["prompt", "connect", "preflight"]);
    assert.equal(
      Object.prototype.hasOwnProperty.call(f.holder, RUNNER_FLAG),
      false,
    );
    assert.match(
      text(f),
      /ABORTED: the preflight did not pass, so NO test was run/,
    );
    assert.equal(f.ended(), 1);
    assert.equal(f.options.settings.password, "");
  }
});

test("a PASSED preflight without a verified identity is not enough (fail closed)", async () => {
  const f = fixture();
  const outcome = await runIntegrationFlow({
    ...f.options,
    preflight: async () => ({
      verdict: "PASSED",
      findings: [],
      identity: null,
    }),
  });
  assert.equal(outcome.verdict, "ABORTED");
  assert.equal(
    Object.prototype.hasOwnProperty.call(f.holder, RUNNER_FLAG),
    false,
  );
});

test("a table that is not InnoDB withholds the rollback-safe capability: the write tests are SKIPPED and do not run", async () => {
  const f = fixture({ engine: "MyISAM" });
  const outcome = await runIntegrationFlow(f.options);
  assert.notEqual(outcome.verdict, "PASSED");
  assert.match(
    text(f),
    /InnoDB check FAILED\. Rollback-only tests will be skipped:/,
  );
  assert.match(text(f), /Table users uses MyISAM, not InnoDB/);
  assert.match(
    text(f),
    /\[SKIP\] fake\.rolled \(rolled-back\): missing: rollback-safe/,
  );
  assert.equal(f.calls.includes("test:rolled"), false);
});

test("no test files found is ABORTED with a message (nothing executed)", async () => {
  const f = fixture({ files: [] });
  const outcome = await runIntegrationFlow(f.options);
  assert.equal(outcome.verdict, "ABORTED");
  assert.match(
    text(f),
    /no \*\.e3\.js test files were found, so nothing was executed/,
  );
});

test("a test file without register() stops the run with a clear error, and the connection and password are still cleaned up", async () => {
  const f = fixture();
  await assert.rejects(
    runIntegrationFlow({ ...f.options, importFile: async () => ({}) }),
    /does not export a register\(registry\) function/,
  );
  assert.equal(f.ended(), 1);
  assert.equal(f.options.settings.password, "");
});

test("if loading a test file throws, the connection is closed and the password cleared", async () => {
  const f = fixture({ importError: new Error("guard said no") });
  await assert.rejects(runIntegrationFlow(f.options), /guard said no/);
  assert.equal(f.ended(), 1);
  assert.equal(f.options.settings.password, "");
});

test("a connection that cannot be opened still clears the password", async () => {
  const f = fixture();
  await assert.rejects(
    runIntegrationFlow({
      ...f.options,
      openConn: async () => {
        throw new Error("no connection");
      },
    }),
    /no connection/,
  );
  assert.equal(f.options.settings.password, "");
});

test("the password never appears in the output, even if a failing test mentions it", async () => {
  const f = fixture({
    tests: (registry) =>
      registry.define({
        id: "fake.leaky",
        title: "t",
        tier: "rolled-back",
        requires: ["db"],
        run: async () => assert.equal("x", PASSWORD, `value was ${PASSWORD}`),
      }),
  });
  await runIntegrationFlow(f.options);
  assert.equal(text(f).includes(PASSWORD), false);
  assert.match(text(f), /\[FAIL\] fake\.leaky/);
});

test("the context handed to the tests has the connection, the run, the window, the engine result and the capabilities", async () => {
  let seen;
  const f = fixture({
    tests: (registry) =>
      registry.define({
        id: "fake.ctx",
        title: "t",
        tier: "rolled-back",
        requires: ["db"],
        run: async (context) => {
          seen = context;
        },
      }),
  });
  await runIntegrationFlow(f.options);
  assert.equal(seen.connection, f.connection);
  assert.equal(seen.run, run);
  assert.match(seen.window.startDate, /^209\d-/);
  assert.equal(seen.engines.ok, true);
  assert.deepEqual([...seen.capabilities].sort(), ["db", "rollback-safe"]);
});

test("the default file loader refuses anything that is not a <name>.e3.js file name (no path tricks)", async () => {
  for (const name of [
    "../src/app.js",
    "x.js",
    "a/b.e3.js",
    "a.e3.js.bak",
    "",
    "..\\x.e3.js",
    "tier1.selftest.js",
  ]) {
    await assert.rejects(
      defaultImportFile(name),
      /not named <name>\.e3\.js/,
      name,
    );
  }
});

// ---- the source rules ----

test("integrationRun.js: no MySQL package, no process.env, no files, no SQL of its own; only fixed helpers talk to the database", () => {
  const code = codeOnly("helpers/integrationRun.js");
  assert.doesNotMatch(
    code,
    /mysql2|node:fs|child_process|dotenv|process\.env|fetch\(|src\/(?:config|data|business|routes|controllers)/,
  );
  assert.doesNotMatch(
    code,
    /["'`]\s*(?:SELECT|INSERT|UPDATE|DELETE|SHOW|START|ROLLBACK|COMMIT)\s/,
  );
  assert.doesNotMatch(code, /connection\.query\(/);
  assert.equal(/\.execute\(/.test(code), false);
});

test("ORDER (integrationRun.js source): preflight, then engine check, then guard activation, then test files, then the tests", () => {
  const code = codeOnly("helpers/integrationRun.js");
  const at = (text) => {
    const index = code.indexOf(text);
    assert.notEqual(index, -1, text);
    return index;
  };
  assert.ok(at("await prompt(") < at("await openConn(settings)"));
  assert.ok(at("await openConn(settings)") < at("await preflight({"));
  assert.ok(at("await preflight({") < at("await readEngines("));
  assert.ok(at("await readEngines(") < at("activateE3Runner({"));
  assert.ok(at("activateE3Runner({") < at("await importFile(file)"));
  assert.ok(at("await importFile(file)") < at("await runTests("));
  assert.match(code, /tiers: \["rolled-back"\]/); // the committed tier is never enabled
  assert.match(
    code,
    /finally \{\s*settings\.password = "";\s*password = "";\s*\}/,
  );
});

test("run.js: --run goes through runIntegrationFlow only, after --check-only/--preflight, before --verify-only, and without direct prompts", () => {
  const source = read("run.js").replace(/\/\/.*$/gm, "");
  const runAt = source.indexOf('if (options.mode === "--run")');
  assert.notEqual(runAt, -1);
  assert.ok(source.indexOf('if (options.mode === "--preflight")') < runAt);
  assert.ok(runAt < source.indexOf("process.stdin.isTTY"));
  const block = source.slice(runAt, source.indexOf("process.stdin.isTTY"));
  assert.match(block, /runIntegrationFlow\(\{ settings \}\)/);
  assert.match(
    block,
    /if \(outcome\.verdict !== "PASSED"\) process\.exitCode = 1;/,
  ); // anything but PASSED gives a failing exit code
  for (const forbidden of [
    /askHidden/,
    /process\.env/,
    /loadConfigAfterChecks/,
    /\.query\(/,
    /mysql2/,
  ])
    assert.doesNotMatch(block, forbidden);
});
