// E3 TEST REGISTRY AND RUNNER (Batch C1): a very small test runner of our own, so the report can say exactly which tests
// were EXECUTED and which were SKIPPED (and why).
//
// Why our own and not `node --test`: Node's test runner starts a separate process for every file. A separate process would
// lose the E3 runner guard and the isolated E3 environment. Our runner runs everything in ONE process, one test at a time.
//
// This file is PURE (C1): it opens no connection, reads no file, never touches process.env and contains no SQL. It only
// keeps a list of tests, runs the functions it is given, and builds the report text. C1 contains NO tests of its own.
//
// A test looks like this (later batches, in files named *.e3.js):
//   registry.define({ id: "triggers.insert-wrong-owner", title: "...", tier: "rolled-back", requires: ["db"], run: async (ctx) => {...} });
//
//   tier "rolled-back"  the test only works inside a transaction that is always rolled back (leaves no rows behind)
//   tier "committed"    the test writes rows that STAY in petcare_test (tagged; there is no cleanup)
//   requires            names of things the runner must provide in context.capabilities. A missing one means SKIPPED.

export const TIERS = Object.freeze(["rolled-back", "committed"]);
export const TEST_ID_PATTERN =
  /^[a-z0-9][a-z0-9-]{0,40}(\.[a-z0-9][a-z0-9-]{0,40}){0,3}$/;

export class E3TestError extends Error {
  constructor(message) {
    super(message);
    this.name = "E3TestError";
  }
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

export function createRegistry() {
  const tests = [];

  return {
    // Adds one test. Everything is checked now, so a mistake is found when the test is defined, not half-way through a run.
    define({ id, title, tier, requires = [], run } = {}) {
      if (typeof id !== "string" || !TEST_ID_PATTERN.test(id))
        throw new E3TestError(
          "A test id must be lowercase words (letters, digits, dashes) separated by dots.",
        );
      if (tests.some((t) => t.id === id))
        throw new E3TestError(`The test id "${id}" is already defined.`);
      if (
        typeof title !== "string" ||
        title.trim() === "" ||
        title.length > 150
      )
        throw new E3TestError(
          `Test "${id}" needs a title of 1 to 150 characters.`,
        );
      if (!TIERS.includes(tier))
        throw new E3TestError(
          `Test "${id}" needs a tier: ${TIERS.join(" or ")}.`,
        );
      if (
        !Array.isArray(requires) ||
        requires.some(
          (r) => typeof r !== "string" || !/^[a-z][a-z0-9-]*$/.test(r),
        )
      ) {
        throw new E3TestError(
          `Test "${id}": requires must be a list of lowercase names.`,
        );
      }
      if (typeof run !== "function")
        throw new E3TestError(`Test "${id}" needs a run function.`);
      tests.push(
        Object.freeze({
          id,
          title,
          tier,
          requires: Object.freeze([...requires]),
          run,
        }),
      );
    },
    // The tests in the order they were defined. (Copies, so nobody can change the registry from outside.)
    list() {
      return tests.map((t) => ({
        id: t.id,
        title: t.title,
        tier: t.tier,
        requires: [...t.requires],
      }));
    },
    // Internal use by runTests.
    entries() {
      return [...tests];
    },
    get size() {
      return tests.length;
    },
  };
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

// An error with fatal === true (for example "the rollback could not be confirmed") stops the whole run: nothing after it runs.
const isFatal = (error) =>
  error !== null && typeof error === "object" && error.fatal === true;

const SAFE_MESSAGE_ERRORS = new Set([
  "AssertionError",
  "E3SafetyError",
  "E3GuardError",
  "E3DbError",
  "E3TestError",
]);

// A short, safe description of a failure: the error name and code, and the message only for errors written by us or by
// assert. Any secret handed in "secrets" is replaced. Never includes a stack trace.
export function describeFailure(error, { secrets = [] } = {}) {
  const name = error?.name ?? "Error";
  let text = name;
  if (error?.code !== undefined && error?.code !== null)
    text += ` (code: ${String(error.code).slice(0, 40)})`;
  if (SAFE_MESSAGE_ERRORS.has(name) && typeof error.message === "string") {
    let message = error.message.split("\n")[0].slice(0, 200);
    for (const secret of secrets)
      if (typeof secret === "string" && secret.length >= 3)
        message = message.split(secret).join("[hidden]");
    text += `: ${message}`;
  }
  return text;
}

// registry: from createRegistry(). context: what the tests get (context.capabilities = a Set of names the runner provides).
// only: a list of test ids or id prefixes ("triggers" selects "triggers.insert-wrong-owner"); empty means all.
// tiers: which tiers may run (default both). Everything not selected is SKIPPED with a reason, never silently dropped.
// Returns one result per registered test, in order: { id, title, tier, status: "passed"|"failed"|"skipped", reason, ms }.
export async function runTests(
  registry,
  {
    context = {},
    only = [],
    tiers = TIERS,
    secrets = [],
    now = () => Date.now(),
  } = {},
) {
  const capabilities =
    context.capabilities instanceof Set ? context.capabilities : new Set();
  const results = [];
  let aborted = false;

  for (const test of registry.entries()) {
    const base = { id: test.id, title: test.title, tier: test.tier, ms: 0 };
    const skip = (reason) =>
      results.push({ ...base, status: "skipped", reason });

    if (aborted) {
      skip("not run: an earlier test hit a fatal safety error");
      continue;
    }
    if (
      only.length > 0 &&
      !only.some((sel) => test.id === sel || test.id.startsWith(`${sel}.`))
    ) {
      skip("not selected");
      continue;
    }
    if (!tiers.includes(test.tier)) {
      skip(`tier "${test.tier}" was not enabled for this run`);
      continue;
    }
    const missing = test.requires.filter((name) => !capabilities.has(name));
    if (missing.length > 0) {
      skip(`missing: ${missing.join(", ")}`);
      continue;
    }

    const started = now();
    try {
      await test.run(context);
      results.push({
        ...base,
        status: "passed",
        reason: "",
        ms: now() - started,
      });
    } catch (error) {
      results.push({
        ...base,
        status: "failed",
        reason: describeFailure(error, { secrets }),
        ms: now() - started,
        fatal: isFatal(error),
      });
      if (isFatal(error)) aborted = true;
    }
  }
  return results;
}

// Counts for the summary line and the exit code.
export function summarize(results) {
  const count = (status) => results.filter((r) => r.status === status).length;
  const passed = count("passed");
  const failed = count("failed");
  const skipped = count("skipped");
  const fatal = results.some((r) => r.fatal === true);
  return {
    total: results.length,
    executed: passed + failed,
    passed,
    failed,
    skipped,
    fatal,
    ok: failed === 0 && !fatal && passed + failed > 0,
  };
}

// The report, as lines to print. It lists EVERY registered test: executed or skipped.
export function renderTestReport(results) {
  const lines = [];
  const summary = summarize(results);
  if (results.length === 0) {
    lines.push("No tests are registered, so nothing was executed.");
    return lines;
  }
  for (const r of results) {
    if (r.status === "passed")
      lines.push(`  [PASS] ${r.id} (${r.tier}, ${r.ms} ms)`);
    else if (r.status === "failed")
      lines.push(`  [FAIL] ${r.id} (${r.tier}): ${r.reason}`);
    else lines.push(`  [SKIP] ${r.id} (${r.tier}): ${r.reason}`);
  }
  lines.push(
    "",
    `Executed: ${summary.executed} (passed ${summary.passed}, failed ${summary.failed}). Skipped: ${summary.skipped}. Registered: ${summary.total}.`,
  );
  if (summary.fatal)
    lines.push(
      "A fatal safety error stopped the run. Do not trust the database state until you have looked at it.",
    );
  else if (summary.executed === 0) lines.push("No test was executed.");
  return lines;
}
