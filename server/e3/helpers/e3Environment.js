// E3 ENVIRONMENT: sets up an isolated environment for the real-MySQL integration tests.
//
// What "isolated" means here:
//   1. Every setting comes from the E3 runner itself (the allowlist in safetyGuard.js plus the password typed at the
//      hidden prompt). Nothing is read from server/.env.
//   2. The existing src/config/env.js calls dotenv.config(), and dotenv would read and parse server/.env. We are not
//      allowed to change env.js, so inside the E3 process only, the import of "dotenv" is redirected to an inert
//      stand-in whose config() reads nothing. server/.env is never opened.
//   3. No PetCare module (config, pool, app, repositories) is imported until every safety check has passed.
//      This file imports only Node built-ins and safetyGuard.js at the top; PetCare code is loaded later with
//      import() inside functions.
//
// Nothing here ever prints or stores the password. It lives only in the "settings" object in memory.
import * as nodeModule from "node:module";
import { randomBytes } from "node:crypto";
import {
  E3_ALLOWED,
  checkE3Settings,
  checkServerIdentity,
} from "./safetyGuard.js";

// Thrown for every refusal. The message is safe to print (no secrets).
export class E3SafetyError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = "E3SafetyError";
    this.problems = problems;
  }
}

// ---------------------------------------------------------------------------
// The settings
// ---------------------------------------------------------------------------

// The only choices you may make from the command line are the host (localhost or 127.0.0.1) and the port.
// Everything else is fixed. The password is added later, from the hidden prompt.
export function buildE3Settings({
  host = E3_ALLOWED.defaultHost,
  port = E3_ALLOWED.defaultPort,
} = {}) {
  return {
    host,
    port,
    user: E3_ALLOWED.user,
    database: E3_ALLOWED.database,
    timezone: E3_ALLOWED.timezone,
    password: "",
  };
}

function refuseIfUnsafe(settings, options) {
  const result = checkE3Settings(settings, options);
  if (!result.ok)
    throw new E3SafetyError(
      "The E3 settings are not safe, so nothing was started.",
      result.problems,
    );
}

// ---------------------------------------------------------------------------
// Keeping server/.env out of it
// ---------------------------------------------------------------------------

// The stand-in for "dotenv". Its config() reads no file and changes nothing. It only counts how often it was called,
// so we can prove that src/config/env.js really used it.
const STUB_SOURCE = `
globalThis.__E3_DOTENV_STUB_CALLS = globalThis.__E3_DOTENV_STUB_CALLS ?? 0;
export function config() {
  globalThis.__E3_DOTENV_STUB_CALLS += 1;
  return { parsed: {} };
}
export const __e3NoDotenvStub = true;
export default { config, __e3NoDotenvStub: true };
`;

// A tiny module that imports "dotenv" the same way env.js does and records whether it got the stand-in.
const PROBE_SOURCE = `
import dotenv from "dotenv";
globalThis.__E3_PROBE_RESULT = dotenv.__e3NoDotenvStub === true;
`;

const asDataUrl = (source) =>
  `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const STUB_URL = asDataUrl(STUB_SOURCE);
const PROBE_URL = asDataUrl(PROBE_SOURCE);

// Older Node versions run hooks in a separate thread and need the hooks as a module. This is that module.
const HOOKS_MODULE_SOURCE = `
const STUB_URL = ${JSON.stringify(STUB_URL)};
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "dotenv" || specifier.startsWith("dotenv/")) return { url: STUB_URL, shortCircuit: true };
  return nextResolve(specifier, context);
}
`;

let isolationVerified = false;

// Redirects "dotenv" to the stand-in for the rest of this process, then PROVES it works before anything else is
// imported. If the proof fails it throws, and the caller must not import config/env.js.
export async function installNoDotenvIsolation() {
  if (isolationVerified) return;

  if (typeof nodeModule.registerHooks === "function") {
    // Newer Node: hooks that run inside this thread.
    nodeModule.registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "dotenv" || specifier.startsWith("dotenv/"))
          return { url: STUB_URL, shortCircuit: true };
        return nextResolve(specifier, context);
      },
    });
  } else if (typeof nodeModule.register === "function") {
    // Older Node: hooks in a module.
    nodeModule.register(asDataUrl(HOOKS_MODULE_SOURCE), import.meta.url);
  } else {
    throw new E3SafetyError(
      "This Node version cannot redirect imports, so server/.env cannot be kept out of the E3 run. Nothing was started.",
    );
  }

  // The proof: import a module that asks for "dotenv" and check that it got the stand-in.
  globalThis.__E3_PROBE_RESULT = undefined;
  try {
    await import(PROBE_URL);
  } catch {
    throw new E3SafetyError(
      "The .env isolation check could not run, so nothing was started.",
    );
  }
  if (globalThis.__E3_PROBE_RESULT !== true) {
    throw new E3SafetyError(
      "The .env isolation check failed (dotenv was not replaced), so nothing was started.",
    );
  }
  isolationVerified = true;
}

// ---------------------------------------------------------------------------
// The process environment, and config/env.js
// ---------------------------------------------------------------------------

// Sets the variables that src/config/env.js reads, from the runner's own settings. Run it AFTER the safety checks.
// It never sets DB_PASSWORD: the password is handed over later, only inside loadConfigAfterChecks().
export function applyE3Environment(settings) {
  refuseIfUnsafe(settings, { requirePassword: false });

  process.env.DB_HOST = settings.host;
  process.env.DB_PORT = String(settings.port);
  process.env.DB_USER = settings.user;
  process.env.DB_NAME = settings.database;
  process.env.DB_TIMEZONE = settings.timezone;
  // Throwaway values, only for this run (env.js insists they exist). The secret is random and never printed.
  process.env.JWT_SECRET = randomBytes(48).toString("hex");
  process.env.JWT_EXPIRES_IN = "1h";
  process.env.BCRYPT_ROUNDS = "4";
  process.env.PORT = "0";
  process.env.CLIENT_ORIGIN = "http://localhost:5173";
}

let configLoaded = false;

// Imports the existing src/config/env.js ONCE and checks that it ended up with exactly the allowed values.
// Returns only non-secret facts. It makes no connection and reads no file.
//
// THE PASSWORD HAND-OVER. src/config/env.js reads process.env.DB_PASSWORD exactly once, when it is first imported,
// and keeps it in config.db.password (src/data/database/pool.js later copies it from there). So the password must be
// in the process environment for the moment of that import, and not a moment longer:
//   1. DB_PASSWORD is set only here, only after every guard and the identity check have passed.
//   2. env.js is imported and captures it.
//   3. DB_PASSWORD is removed from process.env straight away (in a "finally", so also when the import fails).
// So no child process started later can inherit it, and nothing prints it. The only copies left are in memory
// (config.db.password, and later the pool).
// Pass { password } for the hand-over. Without it, env.js is loaded for an offline check, and its password stays "".
// env.js is cached after the first import, so a second call is refused: it could never pick up a new password.
export async function loadConfigAfterChecks(settings, { password } = {}) {
  const handingOverPassword = password !== undefined;
  refuseIfUnsafe(handingOverPassword ? { ...settings, password } : settings, {
    requirePassword: handingOverPassword,
  });
  if (!isolationVerified)
    throw new E3SafetyError(
      "The .env isolation was not verified, so config/env.js was not loaded.",
    );
  if (configLoaded)
    throw new E3SafetyError(
      "config/env.js was already loaded in this run and cannot be loaded again.",
    );
  if (process.env.DB_PASSWORD !== undefined) {
    throw new E3SafetyError(
      "DB_PASSWORD is already set in the environment. Stopping without loading config/env.js.",
    );
  }
  configLoaded = true;

  const callsBefore = globalThis.__E3_DOTENV_STUB_CALLS ?? 0;
  let config;
  if (handingOverPassword) process.env.DB_PASSWORD = password;
  try {
    ({ config } = await import("../../src/config/env.js"));
  } finally {
    delete process.env.DB_PASSWORD; // always: also when the import failed
  }

  if (process.env.DB_PASSWORD !== undefined)
    throw new E3SafetyError(
      "DB_PASSWORD could not be removed from the environment. Stopping.",
    );
  if ((globalThis.__E3_DOTENV_STUB_CALLS ?? 0) <= callsBefore) {
    throw new E3SafetyError(
      "config/env.js did not use the dotenv stand-in. Stopping.",
    );
  }

  const db = config.db;
  const mismatches = [];
  if (db.database !== settings.database) mismatches.push("database");
  if (db.user !== settings.user) mismatches.push("user");
  if (db.host !== settings.host) mismatches.push("host");
  if (db.port !== settings.port) mismatches.push("port");
  if (db.timezone !== settings.timezone) mismatches.push("time zone");
  if (db.password !== (handingOverPassword ? password : ""))
    mismatches.push("password");
  if (mismatches.length > 0) {
    throw new E3SafetyError(
      `config/env.js loaded different settings than the E3 runner supplied (${mismatches.join(", ")}). Stopping.`,
    );
  }

  // Only non-secret facts leave this function.
  return {
    database: db.database,
    user: db.user,
    host: db.host,
    port: db.port,
    timezone: db.timezone,
    passwordHandedOver: handingOverPassword,
  };
}

// ---------------------------------------------------------------------------
// The connection check (the only thing --verify-only does with MySQL)
// ---------------------------------------------------------------------------

// ONE read-only question. Nothing is inserted, updated or deleted.
export const IDENTITY_SQL =
  "SELECT DATABASE() AS db, CURRENT_USER() AS account, USER() AS session_user_name, VERSION() AS version";

// Opens ONE plain mysql2 connection (not the app's pool). The "connect" option lets the tests use a fake (no MySQL).
async function defaultConnect(parameters) {
  const mysql = await import("mysql2/promise");
  return mysql.createConnection(parameters);
}

// A safe sentence for a connection problem. It uses the error CODE only, never the raw error text or the settings.
function describeConnectionProblem(error, settings) {
  const where = `${settings.host}:${settings.port}`;
  switch (error?.code) {
    case "ERR_MODULE_NOT_FOUND":
    case "MODULE_NOT_FOUND":
      return "The mysql2 package could not be loaded. Run npm install in the server folder.";
    case "ECONNREFUSED":
      return `MySQL refused the connection at ${where}. Is MySQL running?`;
    case "ETIMEDOUT":
    case "ENOTFOUND":
      return `MySQL could not be reached at ${where}.`;
    case "ER_ACCESS_DENIED_ERROR":
      return `MySQL refused the account "${settings.user}" or its password.`;
    case "ER_DBACCESS_DENIED_ERROR":
      return `The account "${settings.user}" has no access to "${settings.database}".`;
    case "ER_BAD_DB_ERROR":
      return `The database "${settings.database}" does not exist on this MySQL server.`;
    default:
      return `Could not talk to MySQL (error code: ${error?.code ?? "unknown"}).`;
  }
}

// Connects, asks the one identity question, checks the answer, and closes. It refuses (throws E3SafetyError) unless
// the database, account, host and version are all exactly right. Call it only after every other safety check passed.
// Returns the non-secret identity MySQL reported.
export async function verifyDatabaseIdentity(
  settings,
  { connect = defaultConnect } = {},
) {
  refuseIfUnsafe(settings, { requirePassword: true });

  let connection;
  try {
    connection = await connect({
      host: settings.host,
      port: settings.port,
      user: settings.user,
      password: settings.password,
      database: settings.database,
      connectTimeout: 10000,
    });
  } catch (error) {
    throw new E3SafetyError(describeConnectionProblem(error, settings));
  }

  try {
    let rows;
    try {
      [rows] = await connection.query(IDENTITY_SQL); // the FIRST and ONLY statement
    } catch (error) {
      throw new E3SafetyError(
        `The identity question failed (error code: ${error?.code ?? "unknown"}).`,
      );
    }
    const row = rows?.[0] ?? {};
    const identity = {
      database: row.db,
      account: row.account,
      sessionUser: row.session_user_name,
      version: row.version,
    };

    const result = checkServerIdentity(identity, settings);
    if (!result.ok)
      throw new E3SafetyError(
        "MySQL is not what the E3 tests require, so nothing was started.",
        result.problems,
      );
    return identity;
  } finally {
    try {
      await connection.end();
    } catch {
      // nothing useful to do: the process is about to finish anyway
    }
  }
}
