// OFFLINE self-tests for e3/helpers/e3Guard.js and e3/helpers/requireE3Runner.js.
// No MySQL, no password, no server/.env. A few tests start a tiny child Node process (never MySQL) to prove that an
// E3 test file REALLY refuses to load outside the runner.
// Run:  node --test e3/e3Guard.selftest.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { E3_ALLOWED } from "./helpers/safetyGuard.js";
import { createRunContext } from "./helpers/runContext.js";
import {
  E3GuardError,
  RUNNER_FLAG,
  activateE3Runner,
  assertE3RunnerActive,
} from "./helpers/e3Guard.js";

const run = createRunContext({
  now: new Date("2026-12-01T00:28:00.000Z"),
  random: () => "a1b2c3",
});
const goodSettings = () => ({
  host: "localhost",
  port: 3306,
  user: E3_ALLOWED.user,
  database: E3_ALLOWED.database,
  timezone: E3_ALLOWED.timezone,
  password: "",
});
const goodEnv = () => ({
  DB_NAME: E3_ALLOWED.database,
  DB_USER: E3_ALLOWED.user,
});
const activate = (holder, overrides = {}) =>
  activateE3Runner(
    { settings: goodSettings(), run, identityVerified: true, ...overrides },
    holder,
  );

// ---- activation ----

test("activation stores one frozen record and returns it", () => {
  const holder = {};
  const record = activate(holder);
  assert.deepEqual(record, {
    runId: run.runId,
    database: "petcare_test",
    user: "petcare_e3_test",
  });
  assert.equal(Object.isFrozen(record), true);
  assert.equal(holder[RUNNER_FLAG], record);
});

test("the stored record cannot be replaced, deleted or listed", () => {
  const holder = {};
  activate(holder);
  assert.throws(() => {
    "use strict";
    holder[RUNNER_FLAG] = { runId: "x" };
  }, TypeError);
  assert.throws(() => {
    "use strict";
    delete holder[RUNNER_FLAG];
  }, TypeError);
  assert.throws(
    () => Object.defineProperty(holder, RUNNER_FLAG, { value: {} }),
    TypeError,
  );
  assert.deepEqual(Object.keys(holder), []);
});

test("activation is refused when the identity was not verified (anything but exactly true)", () => {
  for (const bad of [false, undefined, "true", 1, null]) {
    assert.throws(
      () => activate({}, { identityVerified: bad }),
      (e) => e instanceof E3GuardError && /identity/.test(e.message),
      String(bad),
    );
  }
});

test("activation is refused for settings that are not the E3 settings", () => {
  const bad = [
    { database: "petcare" },
    { database: "petcare_test2" },
    { user: "root" },
    { host: "db.example.com" },
    { timezone: "+00:00" },
    { port: 0 },
  ];
  for (const change of bad) {
    const holder = {};
    assert.throws(
      () => activate(holder, { settings: { ...goodSettings(), ...change } }),
      E3GuardError,
      JSON.stringify(change),
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(holder, RUNNER_FLAG),
      false,
      "nothing was stored",
    );
  }
  assert.throws(() => activate({}, { settings: null }), E3GuardError);
});

test("activation is refused without a valid run id", () => {
  for (const bad of [
    undefined,
    null,
    {},
    { runId: "e3r-123" },
    { runId: "E3R-20261201002800-A1B2C3" },
  ]) {
    assert.throws(
      () => activate({}, { run: bad }),
      (e) => e instanceof E3GuardError && /run id/.test(e.message),
    );
  }
});

test("a second activation in the same process is refused", () => {
  const holder = {};
  activate(holder);
  assert.throws(() => activate(holder), /already active/);
});

// ---- the check E3 test files make ----

test("assertE3RunnerActive refuses when nothing activated the runner", () => {
  assert.throws(
    () => assertE3RunnerActive({ env: goodEnv(), holder: {} }),
    (e) =>
      e instanceof E3GuardError &&
      /only run through the E3 runner/.test(e.message),
  );
});

test("assertE3RunnerActive accepts an activated runner with the E3 environment", () => {
  const holder = {};
  const record = activate(holder);
  assert.equal(assertE3RunnerActive({ env: goodEnv(), holder }), record);
});

test("assertE3RunnerActive refuses a wrong environment, naming the problem (never a value)", () => {
  const holder = {};
  activate(holder);
  const cases = [
    [{ DB_NAME: "petcare", DB_USER: E3_ALLOWED.user }, /DB_NAME/],
    [{ DB_NAME: E3_ALLOWED.database, DB_USER: "root" }, /DB_USER/],
    [{ DB_USER: E3_ALLOWED.user }, /DB_NAME/],
    [{ ...goodEnv(), DB_PASSWORD: "super-secret-value" }, /DB_PASSWORD/],
    [{ ...goodEnv(), DB_PASSWORD: "" }, /DB_PASSWORD/],
  ];
  for (const [env, pattern] of cases) {
    assert.throws(
      () => assertE3RunnerActive({ env, holder }),
      (error) => {
        assert.ok(error instanceof E3GuardError);
        const text = `${error.message} ${error.problems.join(" ")}`;
        assert.match(text, pattern);
        assert.doesNotMatch(text, /super-secret-value/); // a secret is never printed
        return true;
      },
    );
  }
});

test("assertE3RunnerActive refuses a record that was forged (not frozen, wrong database, wrong user, bad run id)", () => {
  const forgeries = [
    { runId: run.runId, database: E3_ALLOWED.database, user: E3_ALLOWED.user }, // not frozen
    Object.freeze({
      runId: run.runId,
      database: "petcare",
      user: E3_ALLOWED.user,
    }),
    Object.freeze({
      runId: run.runId,
      database: E3_ALLOWED.database,
      user: "root",
    }),
    Object.freeze({
      runId: "nope",
      database: E3_ALLOWED.database,
      user: E3_ALLOWED.user,
    }),
  ];
  for (const record of forgeries) {
    const holder = {};
    Object.defineProperty(holder, RUNNER_FLAG, { value: record });
    assert.throws(
      () => assertE3RunnerActive({ env: goodEnv(), holder }),
      E3GuardError,
      JSON.stringify(record),
    );
  }
});

test("the flag is a shared (global) key, so every module of one process sees the same record", () => {
  assert.equal(RUNNER_FLAG, Symbol.for("petcare.e3.runner"));
  assert.equal(
    Object.prototype.hasOwnProperty.call(globalThis, RUNNER_FLAG),
    false,
  ); // this self-test never activated the real process
});

// ---- the real file, in a real child process ----

const requireUrl = new URL("./helpers/requireE3Runner.js", import.meta.url)
  .href;
const guardUrl = new URL("./helpers/e3Guard.js", import.meta.url).href;
const runUrl = new URL("./helpers/runContext.js", import.meta.url).href;

// Runs a tiny script in a separate Node process. It never connects to anything.
function runChild(script, env) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env,
    encoding: "utf8",
    timeout: 20000,
  });
}
const cleanEnv = () => {
  const env = { ...process.env };
  for (const name of [
    "DB_NAME",
    "DB_USER",
    "DB_PASSWORD",
    "DB_HOST",
    "DB_PORT",
    "DB_TIMEZONE",
  ])
    delete env[name];
  return env;
};

test("importing requireE3Runner.js outside the runner FAILS (a plain node process, exactly like npm test would)", () => {
  const result = runChild(
    `await import(${JSON.stringify(requireUrl)}); console.log("LOADED");`,
    cleanEnv(),
  );
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /LOADED/);
  assert.match(result.stderr, /only run through the E3 runner/);
});

test("it also fails when the E3 environment names are set but the runner never activated it", () => {
  const env = {
    ...cleanEnv(),
    DB_NAME: E3_ALLOWED.database,
    DB_USER: E3_ALLOWED.user,
  };
  const result = runChild(
    `await import(${JSON.stringify(requireUrl)}); console.log("LOADED");`,
    env,
  );
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /LOADED/);
});

test("importing requireE3Runner.js AFTER a proper activation works (so the guard is not just always failing)", () => {
  const script = `
    import { activateE3Runner } from ${JSON.stringify(guardUrl)};
    import { createRunContext } from ${JSON.stringify(runUrl)};
    const run = createRunContext({ now: new Date("2026-12-01T00:28:00.000Z"), random: () => "a1b2c3" });
    activateE3Runner({
      settings: { host: "localhost", port: 3306, user: "petcare_e3_test", database: "petcare_test", timezone: "+08:00", password: "" },
      run,
      identityVerified: true,
    });
    await import(${JSON.stringify(requireUrl)});
    console.log("LOADED");
  `;
  const env = {
    ...cleanEnv(),
    DB_NAME: E3_ALLOWED.database,
    DB_USER: E3_ALLOWED.user,
  };
  const result = runChild(script, env);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /LOADED/);
});

test("after a proper activation it still fails when the environment was changed to the development database", () => {
  const script = `
    import { activateE3Runner } from ${JSON.stringify(guardUrl)};
    import { createRunContext } from ${JSON.stringify(runUrl)};
    const run = createRunContext({ now: new Date("2026-12-01T00:28:00.000Z"), random: () => "a1b2c3" });
    activateE3Runner({
      settings: { host: "localhost", port: 3306, user: "petcare_e3_test", database: "petcare_test", timezone: "+08:00", password: "" },
      run,
      identityVerified: true,
    });
    await import(${JSON.stringify(requireUrl)});
    console.log("LOADED");
  `;
  const env = { ...cleanEnv(), DB_NAME: "petcare", DB_USER: E3_ALLOWED.user };
  const result = runChild(script, env);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stdout, /LOADED/);
});
