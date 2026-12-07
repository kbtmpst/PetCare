// E3 RUNNER (Step 1): the entry point for the real-MySQL integration tests.
//
// In this step it only CHECKS that it is safe to run. It does not run any tests yet.
//
//   node e3/run.js --check-only    Offline. Checks the safety rules and the isolated environment. No MySQL connection.
//   node e3/run.js --verify-only   Same checks, then asks for the password (hidden), connects to MySQL ONCE and asks
//                                  one read-only question: which database, account, host and version is this?
//                                  Nothing is inserted, updated or deleted.
//   node e3/run.js --preflight     (Batch B) Same safety checks and hidden password prompt, then a READ-ONLY look at the
//                                  test database: account rights, visible databases, table shapes, row counts, the
//                                  reserved date band, and the app's own pool. Nothing is inserted, updated or deleted.
//                                  Add --show-ddl to also print the structure of the six tables (no data).
//   node e3/run.js --run           (Batch C2) Tier 1 ONLY: same safety checks and hidden password prompt, a read-only preflight
//                                  that must PASS, an InnoDB check, then the rollback-only tests in tier1.e3.js. Every test
//                                  ends in ROLLBACK (checked by reading the rows back). No COMMIT, no cleanup.
//   node e3/run.js --list          (Batch C1) STRICTLY OFFLINE: lists the names of the E3 test files. It connects to nothing,
//                                  asks for no password, reads no environment and runs no test.
//   node e3/run.js --help          Shows this help.
//
// Optional: --host=localhost (default) or --host=127.0.0.1, and --port=3306 (default).
//
// Run it from the server folder. It never reads server/.env and never prints the password.
import process from "node:process";
import {
  E3_ALLOWED,
  checkE3Settings,
  checkShellEnvironment,
  describeSettings,
} from "./helpers/safetyGuard.js";
import {
  E3SafetyError,
  buildE3Settings,
  applyE3Environment,
  installNoDotenvIsolation,
  loadConfigAfterChecks,
  verifyDatabaseIdentity,
} from "./helpers/e3Environment.js";
import { askHidden } from "../scripts/terminalPrompt.js";
import { runPreflightFlow } from "./helpers/preflight.js";
import { runIntegrationFlow } from "./helpers/integrationRun.js";
import { findTestFiles } from "./helpers/e3Files.js";

const USAGE = `E3 real-MySQL test runner (Step 1: safety checks only)

Usage (run from the server folder):
  node e3/run.js --check-only     offline safety check, no MySQL connection
  node e3/run.js --verify-only    safety check + one read-only identity check against MySQL
  node e3/run.js --preflight      safety check + read-only preflight of the test database (also asks for the password)
  node e3/run.js --preflight --show-ddl   the same, and also prints the structure of the six tables (no data)
  node e3/run.js --run            Tier 1 real-MySQL tests: preflight must pass first, every test is rolled back (asks for the password)
  node e3/run.js --list           offline: list the E3 test files by name (no MySQL, no password, nothing is run)
  node e3/run.js --help

Options:
  --host=localhost | --host=127.0.0.1   (default: localhost)
  --port=3306                           (default: 3306)

Only the rollback-only Tier 1 tests exist (--run). Tests that keep rows, and cleanup, are not implemented.`;

// Reads the command line. Returns { mode, host, port } or { error }.
function parseArguments(args) {
  const options = {
    mode: null,
    host: E3_ALLOWED.defaultHost,
    port: E3_ALLOWED.defaultPort,
    showDdl: false,
  };

  for (const arg of args) {
    if (arg === "--show-ddl") {
      options.showDdl = true;
    } else if (
      arg === "--check-only" ||
      arg === "--verify-only" ||
      arg === "--preflight" ||
      arg === "--run" ||
      arg === "--list" ||
      arg === "--help" ||
      arg === "-h"
    ) {
      const mode = arg === "-h" ? "--help" : arg;
      if (options.mode !== null && options.mode !== mode)
        return {
          error:
            "Choose only one of --check-only, --verify-only, --preflight, --run, --list or --help.",
        };
      options.mode = mode;
    } else if (arg.startsWith("--host=")) {
      options.host = arg.slice("--host=".length);
    } else if (arg.startsWith("--port=")) {
      const text = arg.slice("--port=".length);
      if (!/^\d{1,5}$/.test(text))
        return {
          error: `--port must be a whole number (got "${text.slice(0, 10)}").`,
        };
      options.port = Number(text);
    } else {
      return { error: `Unknown option "${arg.slice(0, 40)}".` };
    }
  }
  if (options.showDdl && options.mode !== "--preflight")
    return { error: "--show-ddl can only be used together with --preflight." };
  return options;
}

// Prints a refusal and marks the run as failed. Never prints secrets.
function refuse(message, problems = []) {
  console.error(`\nREFUSED: ${message}`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exitCode = 1;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.error) {
    console.error(`${options.error}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (options.mode === "--help") {
    console.log(USAGE);
    return;
  }
  if (options.mode === null) {
    console.error(`Choose a mode.\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }

  // --list is STRICTLY OFFLINE: it is answered here, before any setting, environment, isolation or password is touched.
  if (options.mode === "--list") {
    const files = findTestFiles();
    console.log(
      "E3 integration test files (names only; nothing was imported, connected to or run):",
    );
    if (files.length === 0) console.log("  (none yet)");
    for (const file of files) console.log(`  ${file}`);
    console.log(
      "\nNo MySQL connection was made, no password was asked for and server/.env was not read.",
    );
    console.log(
      "To run the Tier 1 tests (rolled back, nothing is kept): node e3/run.js --run",
    );
    return;
  }

  const settings = buildE3Settings({ host: options.host, port: options.port });

  // --- 1. Safety checks that need no password and no MySQL ----------------------------------------------------
  const settingsCheck = checkE3Settings(settings, { requirePassword: false });
  if (!settingsCheck.ok)
    return refuse("These settings are not allowed.", settingsCheck.problems);

  const shellCheck = checkShellEnvironment(process.env, settings);
  if (!shellCheck.ok)
    return refuse(
      "The terminal you started this from is not clean.",
      shellCheck.problems,
    );

  // --- 2. Isolation: keep server/.env out, then set the non-secret settings ------------------------------------
  await installNoDotenvIsolation();
  applyE3Environment(settings); // never sets DB_PASSWORD

  console.log("Safety checks passed (offline):");
  for (const line of describeSettings(settings)) console.log(`  ${line}`);
  console.log(
    "  server/.env : not read (dotenv is replaced by a stand-in in this process)",
  );

  if (options.mode === "--check-only") {
    // config/env.js is loaded WITHOUT a password, only to prove it ends up with exactly the E3 values.
    await loadConfigAfterChecks(settings);
    console.log(
      "  config/env.js : loaded, with exactly these values (no password involved)",
    );
    console.log(
      "\nCHECK-ONLY PASSED. No connection to MySQL was made and no password was asked for.",
    );
    return;
  }

  // --- 3a. --preflight: the hidden prompt, then the READ-ONLY preflight (Batch B) --------------------------------
  // (the password prompt, the read-only checks and the report all happen inside runPreflightFlow, see helpers/preflight.js)
  if (options.mode === "--preflight") {
    const outcome = await runPreflightFlow({
      settings,
      showDdl: options.showDdl,
    });
    if (outcome.refused) return refuse(outcome.refused, outcome.problems);
    if (outcome.verdict !== "PASSED") process.exitCode = 1;
    return;
  }

  // --- 3b. --run: Tier 1 rollback-only tests (Batch C2). Everything happens inside runIntegrationFlow, see helpers/integrationRun.js
  if (options.mode === "--run") {
    const outcome = await runIntegrationFlow({ settings });
    if (outcome.refused) return refuse(outcome.refused, outcome.problems);
    if (outcome.verdict !== "PASSED") process.exitCode = 1;
    return;
  }

  // --- 3. --verify-only: the hidden prompt, ONE read-only identity check, then the password hand-over -----------
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    return refuse(
      "The password must be typed at a hidden prompt, which needs a real terminal. Nothing was connected.",
    );
  }
  // From the moment the password is typed, everything runs inside try ... finally, so settings.password is cleared on
  // EVERY exit path: a refusal, a MySQL error, a failed identity check, a failed hand-over, and success.
  try {
    settings.password = await askHidden(
      `Password for MySQL account "${settings.user}" (typing is hidden): `,
    );

    const passwordCheck = checkE3Settings(settings, { requirePassword: true });
    if (!passwordCheck.ok)
      return refuse("The password was not accepted.", passwordCheck.problems);

    console.log(
      `\nConnecting to MySQL at ${settings.host}:${settings.port} for ONE read-only identity check...`,
    );
    const identity = await verifyDatabaseIdentity(settings);

    console.log("Identity verified:");
    console.log(`  database : ${identity.database}`);
    console.log(`  account  : ${identity.account}`);
    console.log(
      `  host     : ${identity.sessionUser.slice(identity.sessionUser.lastIndexOf("@") + 1)}`,
    );
    console.log(`  version  : ${identity.version}`);

    // Only now (guards passed, identity verified) does the password go to config/env.js, through a temporary in-memory
    // hand-over that is removed from process.env again straight away. This proves the app's configuration would receive
    // exactly the verified credentials. No pool is created and nothing is sent to MySQL.
    await loadConfigAfterChecks(settings, { password: settings.password });
    console.log(
      "  config/env.js : loaded with the verified password (hand-over removed from the environment)",
    );
    console.log(
      "\nVERIFY-ONLY PASSED. Nothing was inserted, updated or deleted.",
    );
  } finally {
    settings.password = ""; // this run needs it no further
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof E3SafetyError) {
    refuse(error.message, error.problems);
  } else {
    // An unexpected problem: show only its name and code, never its message or stack (they could mention settings).
    console.error(
      `\nUnexpected problem (${error?.name ?? "Error"}, code: ${error?.code ?? "none"}). Nothing was changed.`,
    );
    process.exitCode = 1;
  }
}
