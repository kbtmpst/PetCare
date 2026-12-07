// OFFLINE self-tests for e3/helpers/e3Test.js (the test registry, runner and report). No MySQL, no files, no password.
// The "tests" used here are tiny made-up functions. C1 itself contains no real E3 integration tests.
// Run:  node --test e3/e3Test.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createRegistry,
  runTests,
  summarize,
  renderTestReport,
  describeFailure,
  E3TestError,
  TIERS,
} from "./helpers/e3Test.js";

const noop = async () => {};
const define = (registry, id, overrides = {}) =>
  registry.define({
    id,
    title: `Title of ${id}`,
    tier: "rolled-back",
    run: noop,
    ...overrides,
  });

// ---- defining tests ----

test("a test needs a valid id, a unique id, a title, a known tier, a list of requirements and a run function", () => {
  const registry = createRegistry();
  define(registry, "schema.unique-key");
  const bad = [
    { id: "Schema", title: "t", tier: "rolled-back", run: noop },
    { id: "has space", title: "t", tier: "rolled-back", run: noop },
    { id: "", title: "t", tier: "rolled-back", run: noop },
    { id: "a.b.c.d.e", title: "t", tier: "rolled-back", run: noop },
    { id: "schema.unique-key", title: "t", tier: "rolled-back", run: noop }, // duplicate
    { id: "x1", title: "", tier: "rolled-back", run: noop },
    { id: "x2", title: "t", tier: "forever", run: noop },
    { id: "x3", title: "t", tier: "committed", run: "not a function" },
    { id: "x4", title: "t", tier: "committed", run: noop, requires: "db" },
    { id: "x5", title: "t", tier: "committed", run: noop, requires: ["Db"] },
    { id: "x6", title: "t".repeat(151), tier: "committed", run: noop },
  ];
  for (const definition of bad)
    assert.throws(
      () => registry.define(definition),
      E3TestError,
      JSON.stringify(definition).slice(0, 60),
    );
  assert.throws(() => registry.define(), E3TestError);
  assert.equal(registry.size, 1);
  assert.deepEqual([...TIERS], ["rolled-back", "committed"]);
});

test("list() returns copies in definition order, so nobody can change the registry from outside", () => {
  const registry = createRegistry();
  define(registry, "b.second");
  define(registry, "a.first", { tier: "committed", requires: ["db"] });
  const list = registry.list();
  assert.deepEqual(
    list.map((t) => t.id),
    ["b.second", "a.first"],
  );
  list[0].id = "hacked";
  list.push({ id: "extra" });
  list[1].requires.push("other");
  assert.deepEqual(
    registry.list().map((t) => t.id),
    ["b.second", "a.first"],
  );
  assert.deepEqual(registry.list()[1].requires, ["db"]);
});

// ---- running ----

test("a passing and a failing test are both reported; a failure does not stop the next test", async () => {
  const registry = createRegistry();
  define(registry, "one.passes");
  define(registry, "two.fails", {
    run: async () => {
      assert.equal(1, 2);
    },
  });
  define(registry, "three.passes");
  const results = await runTests(registry);
  assert.deepEqual(
    results.map((r) => [r.id, r.status]),
    [
      ["one.passes", "passed"],
      ["two.fails", "failed"],
      ["three.passes", "passed"],
    ],
  );
  assert.match(results[1].reason, /^AssertionError/);
  const summary = summarize(results);
  assert.deepEqual(
    {
      executed: summary.executed,
      passed: summary.passed,
      failed: summary.failed,
      skipped: summary.skipped,
      ok: summary.ok,
    },
    { executed: 3, passed: 2, failed: 1, skipped: 0, ok: false },
  );
});

test("tests run one at a time, in order (never two at once)", async () => {
  const registry = createRegistry();
  let running = 0;
  let maxRunning = 0;
  const order = [];
  for (const id of ["t1", "t2", "t3"]) {
    define(registry, id, {
      run: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(id);
        running -= 1;
      },
    });
  }
  await runTests(registry);
  assert.equal(maxRunning, 1);
  assert.deepEqual(order, ["t1", "t2", "t3"]);
});

test("a test whose requirement the runner does not provide is SKIPPED with the reason, not run and not hidden", async () => {
  const registry = createRegistry();
  let ran = false;
  define(registry, "needs.http", {
    requires: ["http", "db"],
    run: async () => {
      ran = true;
    },
  });
  define(registry, "needs.db", { requires: ["db"] });
  const results = await runTests(registry, {
    context: { capabilities: new Set(["db"]) },
  });
  assert.equal(ran, false);
  assert.deepEqual(
    results.map((r) => [r.id, r.status, r.reason]),
    [
      ["needs.http", "skipped", "missing: http"],
      ["needs.db", "passed", ""],
    ],
  );
  // no capabilities at all: everything that needs something is skipped
  const none = await runTests(registry);
  assert.deepEqual(
    none.map((r) => r.status),
    ["skipped", "skipped"],
  );
});

test("only: exact ids and id prefixes select tests; the rest are SKIPPED as 'not selected'", async () => {
  const registry = createRegistry();
  for (const id of [
    "triggers.insert",
    "triggers.update",
    "schema.fk",
    "triggersx.other",
  ])
    define(registry, id);
  const byPrefix = await runTests(registry, { only: ["triggers"] });
  assert.deepEqual(
    byPrefix.map((r) => r.status),
    ["passed", "passed", "skipped", "skipped"],
  ); // "triggersx" is not under "triggers"
  assert.equal(byPrefix[2].reason, "not selected");
  const exact = await runTests(registry, { only: ["schema.fk"] });
  assert.deepEqual(
    exact.map((r) => r.status),
    ["skipped", "skipped", "passed", "skipped"],
  );
  const nothingMatches = await runTests(registry, { only: ["nope"] });
  assert.equal(
    nothingMatches.every((r) => r.status === "skipped"),
    true,
  );
});

test("tiers: a tier that was not enabled is SKIPPED with the reason", async () => {
  const registry = createRegistry();
  define(registry, "safe.one", { tier: "rolled-back" });
  define(registry, "writes.one", { tier: "committed" });
  const results = await runTests(registry, { tiers: ["rolled-back"] });
  assert.deepEqual(
    results.map((r) => r.status),
    ["passed", "skipped"],
  );
  assert.match(results[1].reason, /tier "committed" was not enabled/);
});

test("a FATAL error stops the whole run: nothing after it is executed, and it says why", async () => {
  const registry = createRegistry();
  let laterRan = false;
  define(registry, "a.fine");
  define(registry, "b.fatal", {
    run: async () => {
      throw Object.assign(new Error("rollback could not be confirmed"), {
        name: "E3DbError",
        fatal: true,
      });
    },
  });
  define(registry, "c.later", {
    run: async () => {
      laterRan = true;
    },
  });
  const results = await runTests(registry);
  assert.equal(laterRan, false);
  assert.deepEqual(
    results.map((r) => r.status),
    ["passed", "failed", "skipped"],
  );
  assert.match(results[2].reason, /fatal safety error/);
  const summary = summarize(results);
  assert.equal(summary.fatal, true);
  assert.equal(summary.ok, false);
  assert.match(
    renderTestReport(results).join("\n"),
    /fatal safety error stopped the run/,
  );
});

test("a NON-fatal failure (even an E3DbError) does not stop the run", async () => {
  const registry = createRegistry();
  define(registry, "a.fails", {
    run: async () => {
      throw Object.assign(new Error("refused"), { name: "E3DbError" });
    },
  });
  define(registry, "b.runs");
  const results = await runTests(registry);
  assert.deepEqual(
    results.map((r) => r.status),
    ["failed", "passed"],
  );
  assert.equal(summarize(results).fatal, false);
});

test("the context is handed to every test as it is", async () => {
  const registry = createRegistry();
  let seen;
  define(registry, "ctx.check", {
    run: async (context) => {
      seen = context;
    },
  });
  const context = { capabilities: new Set(), marker: 42 };
  await runTests(registry, { context });
  assert.equal(seen, context);
});

// ---- describing failures safely ----

test("failure text: name and code, the message only for assert and E3 errors, never a stack, secrets replaced", () => {
  const secret = "S3cr3t-SENTINEL";
  const plain = new Error(`connection said ${secret}`);
  assert.equal(describeFailure(plain, { secrets: [secret] }), "Error"); // a generic message is NOT shown at all
  const withCode = Object.assign(new Error(`x ${secret}`), {
    code: "ER_BAD_FIELD_ERROR",
  });
  assert.equal(describeFailure(withCode), "Error (code: ER_BAD_FIELD_ERROR)");

  const ours = Object.assign(
    new Error(`The password ${secret} was wrong\nsecond line with a stack`),
    { name: "E3SafetyError" },
  );
  const text = describeFailure(ours, { secrets: [secret] });
  assert.equal(text.includes(secret), false);
  assert.match(text, /\[hidden\]/);
  assert.equal(text.includes("second line"), false);
  assert.equal(
    describeFailure(
      Object.assign(new Error("m".repeat(500)), { name: "E3DbError" }),
    ).length < 260,
    true,
  );
  assert.equal(describeFailure(null), "Error");
  assert.equal(describeFailure(undefined, { secrets: [secret] }), "Error");
});

test("the secret never appears in the report, even when a test fails with it in an assert message", async () => {
  const secret = "S3cr3t-SENTINEL";
  const registry = createRegistry();
  define(registry, "leaky.test", {
    run: async () => assert.equal("a", secret, `compare ${secret}`),
  });
  const results = await runTests(registry, { secrets: [secret] });
  const report = renderTestReport(results).join("\n");
  assert.equal(report.includes(secret), false);
  assert.match(report, /\[FAIL\] leaky\.test/);
});

// ---- the report ----

test("the report lists EVERY registered test as passed, failed or skipped, and a summary of executed and skipped", async () => {
  const registry = createRegistry();
  define(registry, "a.pass");
  define(registry, "b.fail", {
    run: async () => {
      throw new E3TestError("nope");
    },
  });
  define(registry, "c.skip", { requires: ["http"] });
  define(registry, "d.skip-tier", { tier: "committed" });
  const results = await runTests(registry, {
    tiers: ["rolled-back"],
    now: () => 7,
  });
  const lines = renderTestReport(results);
  const text = lines.join("\n");
  assert.match(text, /\[PASS\] a\.pass \(rolled-back, 0 ms\)/);
  assert.match(text, /\[FAIL\] b\.fail \(rolled-back\): E3TestError: nope/);
  assert.match(text, /\[SKIP\] c\.skip \(rolled-back\): missing: http/);
  assert.match(
    text,
    /\[SKIP\] d\.skip-tier \(committed\): tier "committed" was not enabled for this run/,
  );
  assert.match(
    text,
    /Executed: 2 \(passed 1, failed 1\)\. Skipped: 2\. Registered: 4\./,
  );
});

test("with no tests registered the report says nothing was executed, and the run is not 'ok'", async () => {
  const results = await runTests(createRegistry());
  assert.deepEqual(results, []);
  assert.deepEqual(renderTestReport(results), [
    "No tests are registered, so nothing was executed.",
  ]);
  assert.equal(summarize(results).ok, false);
});

test("when every test is skipped the report says no test was executed, and the run is not 'ok'", async () => {
  const registry = createRegistry();
  define(registry, "a.needs", { requires: ["db"] });
  const results = await runTests(registry);
  assert.match(renderTestReport(results).join("\n"), /No test was executed\./);
  assert.equal(summarize(results).ok, false);
});

test("a fully passing run is ok", async () => {
  const registry = createRegistry();
  define(registry, "a.pass");
  const summary = summarize(await runTests(registry));
  assert.equal(summary.ok, true);
});
