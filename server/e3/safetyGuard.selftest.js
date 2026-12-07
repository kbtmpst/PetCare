// OFFLINE self-tests for the E3 safety guard and the isolated environment.
//
// Run them by name (they are NOT part of "npm test": the file name is not one that node --test finds by itself):
//     node --test e3/safetyGuard.selftest.js
//
// What is real here:  the guard rules, the E3 environment code, the real e3/run.js (started as a separate process),
//                     and the real src/config/env.js (loaded with the dotenv stand-in).
// What is fake here:  the MySQL connection (a fake object), and for the dotenv test a stand-in env.js in a temp folder.
// Nothing here connects to MySQL, reads server/.env, or runs any SQL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  E3_ALLOWED,
  checkE3Settings,
  checkShellEnvironment,
  parseMysqlVersion,
  checkMysqlVersion,
  checkServerIdentity,
} from "./helpers/safetyGuard.js";
import {
  E3SafetyError,
  IDENTITY_SQL,
  buildE3Settings,
  applyE3Environment,
  installNoDotenvIsolation,
  loadConfigAfterChecks,
  verifyDatabaseIdentity,
} from "./helpers/e3Environment.js";

const SECRET = "S3cr3t-SENTINEL-do-not-leak";
const serverFolder = fileURLToPath(new URL("..", import.meta.url));
const good = (overrides = {}) => ({
  ...buildE3Settings(),
  password: SECRET,
  ...overrides,
});
const problemsOf = (settings, options) =>
  checkE3Settings(settings, options).problems;

// ---------------------------------------------------------------------------
// The allowlist
// ---------------------------------------------------------------------------

test("the allowed settings are exactly petcare_test, petcare_e3_test and a local host", () => {
  assert.equal(E3_ALLOWED.database, "petcare_test");
  assert.equal(E3_ALLOWED.user, "petcare_e3_test");
  assert.deepEqual([...E3_ALLOWED.hosts], ["localhost", "127.0.0.1"]);
});

test("the default settings pass the guard", () => {
  assert.deepEqual(checkE3Settings(good(), { requirePassword: true }), {
    ok: true,
    problems: [],
  });
  assert.deepEqual(
    checkE3Settings(buildE3Settings(), { requirePassword: false }),
    { ok: true, problems: [] },
  );
  assert.equal(
    checkE3Settings(good({ host: "127.0.0.1" }), { requirePassword: true }).ok,
    true,
  );
});

test("DB_NAME: ONLY the exact string petcare_test is accepted", () => {
  for (const bad of [
    "petcare",
    "PETCARE_TEST",
    "Petcare_Test",
    "petcare_test ",
    " petcare_test",
    "petcare_test2",
    "petcare_testing",
    "petcare-test",
    "test",
    "mysql",
    "information_schema",
    "",
    undefined,
    null,
    0,
    ["petcare_test"],
    { name: "petcare_test" },
  ]) {
    const problems = problemsOf(good({ database: bad }));
    assert.equal(problems.length, 1, JSON.stringify(bad));
    assert.match(problems[0], /database must be exactly "petcare_test"/);
  }
});

test("host: ONLY localhost and 127.0.0.1 are accepted", () => {
  for (const bad of [
    "LOCALHOST",
    "Localhost",
    "localhost ",
    "0.0.0.0",
    "::1",
    "127.0.0.2",
    "192.168.1.10",
    "10.0.0.5",
    "example.com",
    "localhost.example.com",
    "127.0.0.1.example.com",
    "db.internal",
    "",
    undefined,
    null,
    127,
    ["localhost"],
  ]) {
    const problems = problemsOf(good({ host: bad }));
    assert.equal(problems.length, 1, JSON.stringify(bad));
    assert.match(problems[0], /host must be exactly/);
  }
});

test("user: ONLY petcare_e3_test is accepted, and root is called out", () => {
  for (const bad of [
    "root",
    "ROOT",
    "Root",
    "petcare",
    "petcare_e3_test ",
    "PETCARE_E3_TEST",
    "petcare_e3",
    "admin",
    "",
    undefined,
    null,
  ]) {
    const problems = problemsOf(good({ user: bad }));
    assert.equal(problems.length, 1, JSON.stringify(bad));
    assert.match(problems[0], /user must be exactly/);
  }
  assert.match(
    problemsOf(good({ user: "root" }))[0],
    /root account is never allowed/,
  );
  assert.match(
    problemsOf(good({ user: "ROOT" }))[0],
    /root account is never allowed/,
  );
});

test("port and time zone are validated", () => {
  for (const bad of [0, -1, 65536, 3306.5, "3306", NaN, undefined, null]) {
    assert.match(
      problemsOf(good({ port: bad }))[0],
      /port must be a whole number/,
      String(bad),
    );
  }
  for (const ok of [1, 3306, 3307, 65535])
    assert.equal(
      checkE3Settings(good({ port: ok }), { requirePassword: true }).ok,
      true,
      String(ok),
    );
  for (const bad of ["+00:00", "UTC", "+8:00", "", undefined]) {
    assert.match(
      problemsOf(good({ timezone: bad }))[0],
      /time zone must be exactly/,
      String(bad),
    );
  }
});

test("the password is required only when asked for (offline checks do not need one)", () => {
  for (const bad of ["", undefined, null, 123]) {
    const problems = problemsOf(good({ password: bad }), {
      requirePassword: true,
    });
    assert.equal(problems.length, 1, String(bad));
    assert.match(problems[0], /password is required/);
  }
  assert.equal(
    checkE3Settings(good({ password: "" }), { requirePassword: false }).ok,
    true,
  );
});

test("every problem is reported at once, and a missing settings object is refused (not a crash)", () => {
  assert.equal(
    problemsOf(
      good({ database: "petcare", host: "db.example.com", user: "root" }),
    ).length,
    3,
  );
  for (const nothing of [undefined, null, "text", 5])
    assert.equal(checkE3Settings(nothing).ok, false);
});

test("PRIVACY: the password never appears in any problem text", () => {
  const settings = good({
    database: "petcare",
    host: "db.example.com",
    user: "root",
    port: 0,
    timezone: "UTC",
  });
  assert.equal(
    JSON.stringify(
      checkE3Settings(settings, { requirePassword: true }),
    ).includes(SECRET),
    false,
  );
  // even when someone puts the password in the wrong field, only a shortened, quoted value is ever shown
  const leaked = problemsOf(good({ database: SECRET.repeat(5) }));
  assert.ok(leaked.every((p) => p.length < 200));
});

// ---------------------------------------------------------------------------
// The shell
// ---------------------------------------------------------------------------

test("a clean shell passes; the same values as the E3 ones also pass", () => {
  const settings = buildE3Settings();
  assert.equal(checkShellEnvironment({}, settings).ok, true);
  assert.equal(
    checkShellEnvironment(
      {
        DB_NAME: "petcare_test",
        DB_USER: "petcare_e3_test",
        DB_HOST: "localhost",
        DB_PORT: "3306",
        DB_TIMEZONE: "+08:00",
      },
      settings,
    ).ok,
    true,
  );
  assert.equal(
    checkShellEnvironment({ DB_NAME: "", DB_PASSWORD: "" }, settings).ok,
    true,
  ); // empty counts as not set
});

test("a shell that already holds a DIFFERENT database setting is refused (never silently mixed in)", () => {
  const settings = buildE3Settings();
  for (const [name, value] of [
    ["DB_NAME", "petcare"],
    ["DB_USER", "root"],
    ["DB_HOST", "db.example.com"],
    ["DB_PORT", "3307"],
    ["DB_TIMEZONE", "UTC"],
  ]) {
    const result = checkShellEnvironment({ [name]: value }, settings);
    assert.equal(result.ok, false, name);
    assert.match(result.problems[0], new RegExp(name));
  }
});

test("a password in the shell is refused, and its value is never shown", () => {
  const result = checkShellEnvironment(
    { DB_PASSWORD: SECRET },
    buildE3Settings(),
  );
  assert.equal(result.ok, false);
  assert.match(result.problems[0], /DB_PASSWORD is set in the shell/);
  assert.equal(JSON.stringify(result).includes(SECRET), false);
});

// ---------------------------------------------------------------------------
// What MySQL says about itself (simulated answers)
// ---------------------------------------------------------------------------

test("MySQL version: 8.0.16 or newer is accepted; older, MariaDB and unreadable versions are refused", () => {
  for (const ok of [
    "8.0.46",
    "8.0.16",
    "8.0.46-0ubuntu0.22.04.1",
    "8.4.3",
    "9.0.1",
  ])
    assert.deepEqual(checkMysqlVersion(ok), [], ok);
  for (const bad of [
    "8.0.15",
    "8.0.1",
    "5.7.44",
    "10.11.6-MariaDB",
    "8.0.30-MariaDB",
    "",
    "abc",
    undefined,
    null,
  ]) {
    assert.equal(checkMysqlVersion(bad).length, 1, String(bad));
  }
  assert.deepEqual(parseMysqlVersion("8.0.46"), {
    major: 8,
    minor: 0,
    patch: 46,
    isMariaDb: false,
  });
  assert.equal(parseMysqlVersion("nope"), null);
});

const identityFrom = (overrides = {}) => ({
  database: "petcare_test",
  account: "petcare_e3_test@localhost",
  sessionUser: "petcare_e3_test@localhost",
  version: "8.0.46",
  ...overrides,
});

test("the identity MySQL reports must match exactly: database, account, local client host and version", () => {
  const settings = buildE3Settings();
  assert.deepEqual(checkServerIdentity(identityFrom(), settings), {
    ok: true,
    problems: [],
  });
  for (const host of ["localhost", "127.0.0.1", "::1"]) {
    assert.equal(
      checkServerIdentity(
        identityFrom({ sessionUser: `petcare_e3_test@${host}` }),
        settings,
      ).ok,
      true,
      host,
    );
  }
  const wrong = [
    [{ database: "petcare" }, /connected database/],
    [{ database: null }, /connected database/],
    [{ account: "root@localhost" }, /connected account/],
    [{ account: "petcare_e3_test@%" }, /connected account/],
    [{ sessionUser: "petcare_e3_test@192.168.1.20" }, /not this computer/],
    [{ sessionUser: "petcare_e3_test@db.example.com" }, /not this computer/],
    [{ sessionUser: "root@localhost" }, /session user/],
    [{ version: "5.7.44" }, /8\.0\.16 or newer/],
    [{ version: "10.6.12-MariaDB" }, /MariaDB/],
  ];
  for (const [change, pattern] of wrong) {
    const result = checkServerIdentity(identityFrom(change), settings);
    assert.equal(result.ok, false, JSON.stringify(change));
    assert.ok(
      result.problems.some((p) => pattern.test(p)),
      JSON.stringify(change),
    );
  }
  assert.equal(checkServerIdentity(undefined, settings).ok, false);
});

// ---------------------------------------------------------------------------
// The identity check with a FAKE connection (no MySQL)
// ---------------------------------------------------------------------------

function fakeMysql({ row = {}, connectError = null, queryError = null } = {}) {
  const log = { connectParameters: null, queries: [], ended: 0 };
  const connection = {
    query: async (sql) => {
      log.queries.push(sql);
      if (queryError) throw queryError;
      return [
        [
          {
            db: "petcare_test",
            account: "petcare_e3_test@localhost",
            session_user_name: "petcare_e3_test@localhost",
            version: "8.0.46",
            ...row,
          },
        ],
      ];
    },
    end: async () => {
      log.ended += 1;
    },
  };
  return {
    log,
    connect: async (parameters) => {
      log.connectParameters = parameters;
      if (connectError) throw connectError;
      return connection;
    },
  };
}

test("verify: asks exactly ONE question, it is a read-only SELECT, and the connection is closed", async () => {
  const { connect, log } = fakeMysql();
  const identity = await verifyDatabaseIdentity(good(), { connect });
  assert.equal(identity.database, "petcare_test");
  assert.equal(log.queries.length, 1);
  assert.equal(log.queries[0], IDENTITY_SQL);
  assert.match(IDENTITY_SQL, /^SELECT /);
  assert.equal(
    /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REPLACE|SET|USE|LOCK)\b/i.test(
      IDENTITY_SQL,
    ),
    false,
  );
  assert.equal(log.ended, 1);
});

test("verify: connects with the allowed settings only", async () => {
  const { connect, log } = fakeMysql();
  await verifyDatabaseIdentity(good({ host: "127.0.0.1" }), { connect });
  assert.deepEqual(
    {
      host: log.connectParameters.host,
      user: log.connectParameters.user,
      database: log.connectParameters.database,
    },
    { host: "127.0.0.1", user: "petcare_e3_test", database: "petcare_test" },
  );
});

test("verify: unsafe settings are refused BEFORE any connection is attempted", async () => {
  for (const settings of [
    good({ database: "petcare" }),
    good({ user: "root" }),
    good({ host: "db.example.com" }),
    good({ password: "" }),
  ]) {
    const { connect, log } = fakeMysql();
    await assert.rejects(
      verifyDatabaseIdentity(settings, { connect }),
      E3SafetyError,
    );
    assert.equal(log.connectParameters, null);
    assert.equal(log.queries.length, 0);
  }
});

test("verify: a wrong server answer is refused and the connection is still closed", async () => {
  for (const row of [
    { db: "petcare" },
    { account: "root@localhost" },
    { version: "5.7.44" },
    { session_user_name: "petcare_e3_test@10.0.0.9" },
  ]) {
    const { connect, log } = fakeMysql({ row });
    await assert.rejects(
      verifyDatabaseIdentity(good(), { connect }),
      (error) => error instanceof E3SafetyError && error.problems.length > 0,
    );
    assert.equal(log.ended, 1);
  }
});

test("verify: connection problems give a safe message (error code only) and never expose the password", async () => {
  for (const code of [
    "ECONNREFUSED",
    "ER_ACCESS_DENIED_ERROR",
    "ER_BAD_DB_ERROR",
    "ER_DBACCESS_DENIED_ERROR",
    "ETIMEDOUT",
    "ERR_MODULE_NOT_FOUND",
    "SOMETHING_ELSE",
  ]) {
    // the raw error text deliberately contains the password, to prove it is not passed along
    const rawError = Object.assign(
      new Error(`Access denied (using password: YES) ${SECRET}`),
      { code },
    );
    const { connect } = fakeMysql({ connectError: rawError });
    await assert.rejects(
      verifyDatabaseIdentity(good(), { connect }),
      (error) => {
        assert.ok(error instanceof E3SafetyError, code);
        assert.equal(
          JSON.stringify([error.message, error.problems]).includes(SECRET),
          false,
          code,
        );
        assert.equal(
          error.message.includes("Access denied (using"),
          false,
          code,
        );
        return true;
      },
    );
  }
});

test("verify: a failing identity question gives a safe message and the connection is closed", async () => {
  const { connect, log } = fakeMysql({
    queryError: Object.assign(new Error(`boom ${SECRET}`), { code: "ER_X" }),
  });
  await assert.rejects(
    verifyDatabaseIdentity(good(), { connect }),
    (error) =>
      error instanceof E3SafetyError && !error.message.includes(SECRET),
  );
  assert.equal(log.ended, 1);
});

// ---------------------------------------------------------------------------
// The environment and the dotenv stand-in
// ---------------------------------------------------------------------------

function withCleanEnvironment(work) {
  const names = [
    "DB_HOST",
    "DB_PORT",
    "DB_USER",
    "DB_PASSWORD",
    "DB_NAME",
    "DB_TIMEZONE",
    "JWT_SECRET",
    "JWT_EXPIRES_IN",
    "BCRYPT_ROUNDS",
    "PORT",
    "CLIENT_ORIGIN",
    "E3_SENTINEL_FROM_DOTENV_FILE",
  ];
  const saved = Object.fromEntries(
    names.map((name) => [name, process.env[name]]),
  );
  for (const name of names) delete process.env[name];
  const restore = () => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  };
  return Promise.resolve().then(work).finally(restore);
}

test("applyE3Environment sets the allowed values, a random JWT secret, and NO database password", () =>
  withCleanEnvironment(() => {
    applyE3Environment(buildE3Settings({ host: "127.0.0.1", port: 3307 }));
    assert.equal(process.env.DB_NAME, "petcare_test");
    assert.equal(process.env.DB_USER, "petcare_e3_test");
    assert.equal(process.env.DB_HOST, "127.0.0.1");
    assert.equal(process.env.DB_PORT, "3307");
    assert.equal(process.env.DB_TIMEZONE, "+08:00");
    assert.equal(process.env.DB_PASSWORD, undefined);
    assert.ok(
      process.env.JWT_SECRET.length >= 32 &&
        !process.env.JWT_SECRET.startsWith("replace_with"),
    );
    const first = process.env.JWT_SECRET;
    applyE3Environment(buildE3Settings());
    assert.notEqual(
      process.env.JWT_SECRET,
      first,
      "a fresh random secret each time",
    );
  }));

test("applyE3Environment refuses unsafe settings and leaves the environment untouched", () =>
  withCleanEnvironment(() => {
    for (const settings of [
      buildE3Settings({ host: "db.example.com" }),
      { ...buildE3Settings(), database: "petcare" },
      { ...buildE3Settings(), user: "root" },
    ]) {
      assert.throws(() => applyE3Environment(settings), E3SafetyError);
    }
    assert.equal(process.env.DB_NAME, undefined);
    assert.equal(process.env.JWT_SECRET, undefined);
  }));

test("config/env.js is not loaded before the isolation is verified", () =>
  withCleanEnvironment(async () => {
    // (this test file never installs the isolation before this point)
    await assert.rejects(
      loadConfigAfterChecks(buildE3Settings()),
      /isolation was not verified/,
    );
  }));

test("ISOLATION (stand-in env.js, simulated): dotenv is replaced, so a .env file next to it is never read", async () => {
  const folder = mkdtempSync(join(tmpdir(), "e3-isolation-"));
  try {
    writeFileSync(
      join(folder, ".env"),
      "E3_SENTINEL_FROM_DOTENV_FILE=leaked\n",
    );
    writeFileSync(
      join(folder, "fakeEnv.js"),
      [
        'import dotenv from "dotenv";',
        `dotenv.config({ path: ${JSON.stringify(join(folder, ".env"))} });`,
        "export const seen = process.env.E3_SENTINEL_FROM_DOTENV_FILE ?? null;",
      ].join("\n"),
    );
    await withCleanEnvironment(async () => {
      const callsBefore = globalThis.__E3_DOTENV_STUB_CALLS ?? 0;
      await installNoDotenvIsolation();
      await installNoDotenvIsolation(); // safe to call twice
      const { seen } = await import(
        pathToFileURL(join(folder, "fakeEnv.js")).href
      );
      assert.equal(
        seen,
        null,
        "nothing from the .env file may reach the environment",
      );
      assert.equal(process.env.E3_SENTINEL_FROM_DOTENV_FILE, undefined);
      assert.equal(
        globalThis.__E3_DOTENV_STUB_CALLS,
        callsBefore + 1,
        "the stand-in's config() was the one called",
      );
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the REAL src/config/env.js loads with the stand-in, and ends up with exactly the E3 values", () =>
  withCleanEnvironment(async () => {
    const settings = buildE3Settings();
    applyE3Environment(settings);
    await installNoDotenvIsolation();
    const summary = await loadConfigAfterChecks(settings);
    assert.deepEqual(summary, {
      database: "petcare_test",
      user: "petcare_e3_test",
      host: "localhost",
      port: 3306,
      timezone: "+08:00",
      passwordHandedOver: false, // no password is involved in this offline load
    });
    assert.equal(JSON.stringify(summary).includes(SECRET), false);
  }));

// ---------------------------------------------------------------------------
// The code itself
// ---------------------------------------------------------------------------

test("the E3 helper and runner files import NO PetCare module statically (only Node built-ins and each other)", () => {
  for (const file of [
    "helpers/safetyGuard.js",
    "helpers/e3Environment.js",
    "run.js",
  ]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    const staticImports = source
      .split("\n")
      .filter((line) => /^import\s/.test(line));
    for (const line of staticImports) {
      assert.equal(
        /src\//.test(line) ||
          /database\/pool|repositories|config\/env/.test(line),
        false,
        `${file}: ${line}`,
      );
    }
  }
});

test("the E3 files never read .env themselves", () => {
  for (const file of [
    "helpers/safetyGuard.js",
    "helpers/e3Environment.js",
    "run.js",
  ]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.equal(
      /readFile|readFileSync|dotenv\.config|require\(["']dotenv/.test(
        source.replace(/\/\/.*$/gm, ""),
      ),
      false,
      file,
    );
  }
});

// ---------------------------------------------------------------------------
// The real runner, started as a separate process (still offline: no MySQL is contacted)
// ---------------------------------------------------------------------------

function runRunner(args, extraEnvironment = {}) {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    if (/^(DB_|JWT_|E3_|BCRYPT_)/.test(name)) delete environment[name];
  }
  const result = spawnSync(process.execPath, ["e3/run.js", ...args], {
    cwd: serverFolder,
    env: { ...environment, ...extraEnvironment },
    encoding: "utf8",
    timeout: 30000,
  });
  return { status: result.status, text: `${result.stdout}\n${result.stderr}` };
}

test("run.js --check-only passes offline and says that no connection was made and .env was not read", () => {
  const { status, text } = runRunner(["--check-only"]);
  assert.equal(status, 0, text);
  assert.match(
    text,
    /CHECK-ONLY PASSED\. No connection to MySQL was made and no password was asked for\./,
  );
  assert.equal(
    /Password for MySQL/.test(text),
    false,
    "--check-only must never show the password prompt",
  );
  assert.match(text, /database : petcare_test/);
  assert.match(text, /user     : petcare_e3_test/);
  assert.match(text, /server\/\.env : not read/);
});

test("run.js --check-only refuses a shell that holds another database name, or a password", () => {
  let result = runRunner(["--check-only"], { DB_NAME: "petcare" });
  assert.equal(result.status, 1);
  assert.match(result.text, /REFUSED/);
  assert.match(result.text, /DB_NAME/);

  result = runRunner(["--check-only"], { DB_PASSWORD: SECRET });
  assert.equal(result.status, 1);
  assert.match(result.text, /DB_PASSWORD is set in the shell/);
  assert.equal(result.text.includes(SECRET), false);
});

test("run.js refuses a non-local host and a mode-less call", () => {
  let result = runRunner(["--check-only", "--host=db.example.com"]);
  assert.equal(result.status, 1);
  assert.match(result.text, /host must be exactly/);

  result = runRunner([]);
  assert.equal(result.status, 2);
  result = runRunner(["--check-only", "--verify-only"]);
  assert.equal(result.status, 2);
  result = runRunner(["--delete-everything"]);
  assert.equal(result.status, 2);
});

test("run.js --verify-only without a real terminal stops BEFORE asking for a password or connecting", () => {
  const { status, text } = runRunner(["--verify-only"]);
  assert.equal(status, 1);
  assert.match(text, /needs a real terminal/);
  assert.match(text, /Nothing was connected/);
  assert.equal(/Connecting to MySQL/.test(text), false);
});

// ---------------------------------------------------------------------------
// The isolation when Node's hook features are missing or misbehave (each case runs in its OWN process)
// ---------------------------------------------------------------------------

const environmentModuleUrl = new URL(
  "./helpers/e3Environment.js",
  import.meta.url,
).href;

// Starts a fresh Node process, lets "prelude" tamper with node:module first, then runs installNoDotenvIsolation().
// Prints "RESULT:INSTALLED" or "RESULT:REFUSED:<name>:<message>".
function runIsolationInChild(prelude) {
  const code = `
    import { createRequire } from "node:module";
    const real = createRequire(import.meta.url)("node:module");
    ${prelude}
    real.syncBuiltinESMExports();
    const { installNoDotenvIsolation } = await import(${JSON.stringify(environmentModuleUrl)});
    try {
      await installNoDotenvIsolation();
      console.log("RESULT:INSTALLED");
    } catch (error) {
      console.log("RESULT:REFUSED:" + error.name + ":" + error.message);
    }
  `;
  const result = spawnSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", code],
    {
      cwd: serverFolder,
      encoding: "utf8",
      timeout: 30000,
    },
  );
  return `${result.stdout}\n${result.stderr}`;
}

test("ISOLATION: with the normal Node hooks it installs and proves itself (own process)", () => {
  assert.match(runIsolationInChild(""), /RESULT:INSTALLED/);
});

test("ISOLATION: if Node has NO hook feature at all, it refuses (so config/env.js would never be loaded)", () => {
  const output = runIsolationInChild(
    "real.registerHooks = undefined; real.register = undefined;",
  );
  assert.match(
    output,
    /RESULT:REFUSED:E3SafetyError:.*cannot redirect imports/,
  );
});

test("ISOLATION: if the hooks do nothing, the proof fails and it refuses", () => {
  const output = runIsolationInChild("real.registerHooks = () => {};");
  assert.match(
    output,
    /RESULT:REFUSED:E3SafetyError:.*isolation check could not run/,
  );
});

test("ISOLATION: if dotenv is redirected to something that is NOT the stand-in, the proof fails and it refuses", () => {
  const output = runIsolationInChild(`
    const original = real.registerHooks;
    real.registerHooks = () => original({
      resolve(specifier, context, nextResolve) {
        if (specifier === "dotenv") return { url: "data:text/javascript,export default {}", shortCircuit: true };
        return nextResolve(specifier, context);
      },
    });
  `);
  assert.match(
    output,
    /RESULT:REFUSED:E3SafetyError:.*dotenv was not replaced/,
  );
});

// The older-Node way (module.register) is used when module.registerHooks is missing. Skipped on a Node without it.
const hasModuleRegister =
  typeof createRequire(import.meta.url)("node:module").register === "function";

test(
  "ISOLATION: the older-Node fallback (module.register) also installs and proves itself",
  { skip: !hasModuleRegister && "this Node has no module.register" },
  () => {
    assert.match(
      runIsolationInChild("real.registerHooks = undefined;"),
      /RESULT:INSTALLED/,
    );
  },
);

// ---------------------------------------------------------------------------
// The password hand-over to src/config/env.js
// ---------------------------------------------------------------------------
// env.js can be loaded only ONCE per process, so every scenario here runs in its OWN fresh Node process.
// The scenario prints only true/false facts as JSON. The password (a fake sentinel) is passed to the child through
// an environment variable named E3_TEST_SENTINEL, which is NOT DB_PASSWORD (so the child starts "clean").
// The parent then checks that the sentinel appears nowhere in the child's output.

// Runs "scenario" (JavaScript text) in a fresh process, after the real isolation and the non-secret environment are set.
// Inside the scenario these are available: E (the e3Environment module), settings, SENTINEL, spawnSync, envUrl.
function runHandoverScenario(scenario) {
  const code = `
    import { spawnSync } from "node:child_process";
    const E = await import(${JSON.stringify(environmentModuleUrl)});
    const SENTINEL = process.env.E3_TEST_SENTINEL;
    const envUrl = ${JSON.stringify(new URL("../src/config/env.js", import.meta.url).href)};
    const settings = E.buildE3Settings();
    await E.installNoDotenvIsolation();
    E.applyE3Environment(settings);
    const facts = {};
    const childSeesPassword = () =>
      spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.env.DB_PASSWORD !== undefined))"], { encoding: "utf8" }).stdout === "true";
    ${scenario}
    console.log("FACTS:" + JSON.stringify(facts));
  `;
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    if (/^(DB_|JWT_|E3_|BCRYPT_)/.test(name)) delete environment[name];
  }
  const result = spawnSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", code],
    {
      cwd: serverFolder,
      env: { ...environment, E3_TEST_SENTINEL: SECRET },
      encoding: "utf8",
      timeout: 30000,
    },
  );
  const text = `${result.stdout}\n${result.stderr}`;
  const match = /FACTS:(.*)/.exec(result.stdout);
  return { text, facts: match ? JSON.parse(match[1]) : null };
}

test("HAND-OVER: env.js captures the typed password, then DB_PASSWORD is gone and no child process can inherit it", () => {
  const { text, facts } = runHandoverScenario(`
    const summary = await E.loadConfigAfterChecks(settings, { password: SENTINEL });
    const { config } = await import(envUrl);
    facts.capturedInConfig = config.db.password === SENTINEL;
    facts.removedFromEnvironment = process.env.DB_PASSWORD === undefined;
    facts.childProcessSeesIt = childSeesPassword();
    facts.summaryIsNonSecret = !JSON.stringify(summary).includes(SENTINEL) && summary.passwordHandedOver === true;
    facts.otherSettingsExact = config.db.database === "petcare_test" && config.db.user === "petcare_e3_test" && config.db.host === "localhost";
  `);
  assert.deepEqual(
    facts,
    {
      capturedInConfig: true,
      removedFromEnvironment: true,
      childProcessSeesIt: false,
      summaryIsNonSecret: true,
      otherSettingsExact: true,
    },
    text,
  );
  assert.equal(
    text.includes(SECRET),
    false,
    "the password must not appear in any output",
  );
});

test("HAND-OVER: without a password, env.js keeps an EMPTY password and DB_PASSWORD is never set", () => {
  const { text, facts } = runHandoverScenario(`
    await E.loadConfigAfterChecks(settings);
    const { config } = await import(envUrl);
    facts.passwordIsEmpty = config.db.password === "";
    facts.environmentClean = process.env.DB_PASSWORD === undefined;
  `);
  assert.deepEqual(
    facts,
    { passwordIsEmpty: true, environmentClean: true },
    text,
  );
});

test("HAND-OVER: an empty or missing password is refused and env.js is NOT loaded", () => {
  const { text, facts } = runHandoverScenario(`
    for (const bad of ["", null, 123]) {
      try { await E.loadConfigAfterChecks(settings, { password: bad }); facts["accepted_" + String(bad)] = true; }
      catch (error) { facts["refused_" + String(bad)] = error instanceof E.E3SafetyError; }
    }
    facts.envJsNeverLoaded = (globalThis.__E3_DOTENV_STUB_CALLS ?? 0) === 0; // the stand-in's config() runs only when env.js is imported
    facts.environmentClean = process.env.DB_PASSWORD === undefined;
  `);
  assert.deepEqual(
    facts,
    {
      refused_: true,
      refused_null: true,
      refused_123: true,
      envJsNeverLoaded: true,
      environmentClean: true,
    },
    text,
  );
});

test("HAND-OVER: if importing env.js FAILS, DB_PASSWORD is still removed, and nothing leaks", () => {
  const { text, facts } = runHandoverScenario(`
    process.env.JWT_SECRET = "too-short"; // makes the real env.js throw while it is being imported
    try { await E.loadConfigAfterChecks(settings, { password: SENTINEL }); facts.threw = false; }
    catch (error) { facts.threw = true; facts.messageIsSafe = !String(error.message).includes(SENTINEL); }
    facts.removedFromEnvironment = process.env.DB_PASSWORD === undefined;
    facts.childProcessSeesIt = childSeesPassword();
  `);
  assert.deepEqual(
    facts,
    {
      threw: true,
      messageIsSafe: true,
      removedFromEnvironment: true,
      childProcessSeesIt: false,
    },
    text,
  );
  assert.equal(
    text.includes(SECRET),
    false,
    "the password must not appear in any output",
  );
});

test("HAND-OVER: a second load is refused (after a success AND after a failure), and never sets DB_PASSWORD again", () => {
  const { text, facts } = runHandoverScenario(`
    await E.loadConfigAfterChecks(settings, { password: SENTINEL });
    for (const [name, options] of [["withPassword", { password: SENTINEL }], ["withoutPassword", undefined]]) {
      try { await E.loadConfigAfterChecks(settings, options); facts["secondLoad_" + name] = "allowed"; }
      catch (error) { facts["secondLoad_" + name] = /already loaded/.test(error.message) ? "refused" : "other:" + error.message; }
    }
    facts.environmentClean = process.env.DB_PASSWORD === undefined;
  `);
  assert.deepEqual(
    facts,
    {
      secondLoad_withPassword: "refused",
      secondLoad_withoutPassword: "refused",
      environmentClean: true,
    },
    text,
  );

  const afterFailure = runHandoverScenario(`
    process.env.JWT_SECRET = "too-short";
    try { await E.loadConfigAfterChecks(settings, { password: SENTINEL }); } catch {}
    process.env.JWT_SECRET = "x".repeat(48);
    try { await E.loadConfigAfterChecks(settings, { password: SENTINEL }); facts.retry = "allowed"; }
    catch (error) { facts.retry = /already loaded/.test(error.message) ? "refused" : "other:" + error.message; }
    facts.environmentClean = process.env.DB_PASSWORD === undefined;
  `);
  assert.deepEqual(
    afterFailure.facts,
    { retry: "refused", environmentClean: true },
    afterFailure.text,
  );
  assert.equal(afterFailure.text.includes(SECRET), false);
});

test("HAND-OVER: a DB_PASSWORD that is already in the environment is refused, and env.js is not loaded", () => {
  const { text, facts } = runHandoverScenario(`
    process.env.DB_PASSWORD = "already-there";
    try { await E.loadConfigAfterChecks(settings, { password: SENTINEL }); facts.refused = false; }
    catch (error) { facts.refused = error instanceof E.E3SafetyError && /already set/.test(error.message); }
    facts.envJsNeverLoaded = (globalThis.__E3_DOTENV_STUB_CALLS ?? 0) === 0;
    delete process.env.DB_PASSWORD;
  `);
  assert.deepEqual(facts, { refused: true, envJsNeverLoaded: true }, text);
  assert.equal(
    text.includes("already-there"),
    false,
    "even a stray DB_PASSWORD value is never printed",
  );
});

test("ORDER: the identity check never loads env.js and never puts the password in the environment", () => {
  const { text, facts } = runHandoverScenario(`
    const seenDuringConnect = {};
    const connect = async () => {
      seenDuringConnect.envJsLoaded = (globalThis.__E3_DOTENV_STUB_CALLS ?? 0) > 0; // env.js calls the stand-in's config() when imported
      seenDuringConnect.passwordInEnvironment = process.env.DB_PASSWORD !== undefined;
      return {
        query: async () => [[{ db: "petcare_test", account: "petcare_e3_test@localhost", session_user_name: "petcare_e3_test@localhost", version: "8.0.46" }]],
        end: async () => {},
      };
    };
    await E.verifyDatabaseIdentity({ ...settings, password: SENTINEL }, { connect });
    facts.envJsLoadedDuringConnect = seenDuringConnect.envJsLoaded;
    facts.passwordInEnvironmentDuringConnect = seenDuringConnect.passwordInEnvironment;
    facts.envJsLoadedAfterwards = (globalThis.__E3_DOTENV_STUB_CALLS ?? 0) > 0;
  `);
  assert.deepEqual(
    facts,
    {
      envJsLoadedDuringConnect: false,
      passwordInEnvironmentDuringConnect: false,
      envJsLoadedAfterwards: false,
    },
    text,
  );
});

test("ORDER (run.js source): prompt, then identity check, then the password hand-over; --check-only never prompts", () => {
  const source = readFileSync(
    new URL("./run.js", import.meta.url),
    "utf8",
  ).replace(/\/\/.*$/gm, "");
  const at = (text) => {
    const index = source.indexOf(text);
    assert.notEqual(index, -1, `run.js should contain: ${text}`);
    return index;
  };
  const checkOnlyBlock = source.slice(
    at('if (options.mode === "--check-only")'),
    at("process.stdin.isTTY"),
  );

  // the order that matters
  assert.ok(
    at("installNoDotenvIsolation()") < at("applyE3Environment(settings)"),
    "isolation before the environment",
  );
  assert.ok(
    at("applyE3Environment(settings)") < at("loadConfigAfterChecks(settings)"),
    "environment before the offline load",
  );
  assert.ok(
    at("askHidden(") < at("verifyDatabaseIdentity(settings)"),
    "prompt before the identity check",
  );
  assert.ok(
    at("verifyDatabaseIdentity(settings)") <
      at("loadConfigAfterChecks(settings, { password"),
    "identity check before the hand-over",
  );
  assert.ok(
    at("loadConfigAfterChecks(settings, { password") <
      at('settings.password = ""'),
    "password cleared after the hand-over",
  );

  // the offline load is inside --check-only, which never prompts; the hand-over is the only other load
  assert.ok(checkOnlyBlock.includes("loadConfigAfterChecks(settings)"));
  assert.equal(checkOnlyBlock.includes("askHidden"), false);
  assert.equal(
    source.split("loadConfigAfterChecks(").length - 1,
    2,
    "exactly two calls: offline and hand-over",
  );
  assert.equal(
    /DB_PASSWORD/.test(source),
    false,
    "run.js itself never touches DB_PASSWORD",
  );
});

test("ORDER (e3Environment.js source): DB_PASSWORD is set in exactly ONE place, with a removal in a finally block", () => {
  const source = readFileSync(
    new URL("./helpers/e3Environment.js", import.meta.url),
    "utf8",
  ).replace(/\/\/.*$/gm, "");
  assert.equal(
    source.split("process.env.DB_PASSWORD =").length - 1,
    1,
    "one assignment",
  );
  assert.equal(source.split("process.env.DB_PASSWORD = ").length - 1, 1);
  assert.match(source, /finally\s*\{\s*delete process\.env\.DB_PASSWORD;/);
  const assignment = source.indexOf("process.env.DB_PASSWORD = password");
  assert.ok(
    source.indexOf("isolationVerified)") < assignment,
    "the isolation is checked before the assignment",
  );
  assert.ok(
    source.indexOf("refuseIfUnsafe(handingOverPassword") < assignment,
    "the guard runs before the assignment",
  );
  assert.ok(
    assignment < source.indexOf('import("../../src/config/env.js")'),
    "set right before the import",
  );
});
