// E3 INTEGRATION RUN (Batch C2): the `node e3/run.js --run` flow. Tier 1 ONLY: every test runs inside a transaction that is
// always rolled back. No committed (kept) tests are enabled, and there is no cleanup.
//
// Order (each step stops the run if it fails):
//   1. a real terminal, then the hidden password prompt, then the password check
//   2. ONE direct connection with the E3 account
//   3. the read-only PREFLIGHT (identity first). Anything other than PASSED stops here: no test is run.
//   4. the InnoDB check. Without a clean answer the rollback-only tests are SKIPPED (capability "rollback-safe" is withheld).
//   5. only now is the E3 runner guard activated, and the test files (*.e3.js) are loaded
//   6. the tests run one at a time; the report lists every test as passed, failed or skipped
//   7. always: the connection is closed and the password reference is cleared (try ... finally)
// This file never reads server/.env and never touches process.env. The runner (run.js) has already applied the E3 settings.
import { checkE3Settings } from "./safetyGuard.js";
import { askHidden } from "../../scripts/terminalPrompt.js";
import { createRunContext, createDateWindow } from "./runContext.js";
import { activateE3Runner } from "./e3Guard.js";
import { runPreflight, openConnection, renderReport } from "./preflight.js";
import { readEngines } from "./innodbCheck.js";
import {
  createRegistry,
  runTests,
  summarize,
  renderTestReport,
} from "./e3Test.js";
import { findTestFiles, TEST_FILE_PATTERN } from "./e3Files.js";

// Loads one test file from the e3 folder. The name must look like <name>.e3.js (checked again here).
export async function defaultImportFile(name) {
  if (!TEST_FILE_PATTERN.test(name))
    throw new Error("Refusing to load a file that is not named <name>.e3.js.");
  return import(`../${name}`);
}

// Returns { refused, problems } or { verdict: "PASSED" | "FAILED" | "ABORTED" }.
// The extra options exist so the self-tests can use fakes.
export async function runIntegrationFlow({
  settings,
  log = console.log,
  isTerminal = () =>
    Boolean(process.stdin.isTTY) &&
    typeof process.stdin.setRawMode === "function",
  prompt = askHidden,
  openConn = openConnection,
  preflight = runPreflight,
  run = createRunContext(),
  holder = globalThis,
  findFiles = findTestFiles,
  importFile = defaultImportFile,
}) {
  if (!isTerminal())
    return {
      refused:
        "The password must be typed at a hidden prompt, which needs a real terminal. Nothing was connected.",
      problems: [],
    };

  // From the moment the password is typed, everything runs inside try ... finally (see preflight.js for the same pattern).
  let password = "";
  try {
    password = await prompt(
      `Password for MySQL account "${settings.user}" (typing is hidden): `,
    );
    settings.password = password;
    const passwordCheck = checkE3Settings(settings, { requirePassword: true });
    if (!passwordCheck.ok)
      return {
        refused: "The password was not accepted.",
        problems: passwordCheck.problems,
      };

    log(`\nE3 Tier 1 run ${run.runId}`);
    log(
      "Only rollback-only tests will run. Nothing is saved: every test ends in ROLLBACK, and there is no COMMIT and no cleanup.",
    );
    log(`Connecting to MySQL at ${settings.host}:${settings.port}...`);
    const connection = await openConn(settings);
    try {
      return await runOnConnection({
        connection,
        settings,
        run,
        password,
        log,
        preflight,
        holder,
        findFiles,
        importFile,
      });
    } finally {
      try {
        await connection.end();
      } catch {
        // nothing useful to do: the process is about to finish anyway
      }
    }
  } finally {
    settings.password = "";
    password = "";
  }
}

async function runOnConnection({
  connection,
  settings,
  run,
  password,
  log,
  preflight,
  holder,
  findFiles,
  importFile,
}) {
  // ---- 3. preflight (identity is its FIRST statement) ----
  const pre = await preflight({ connection, settings, run });
  if (
    pre.verdict !== "PASSED" ||
    pre.identity === null ||
    pre.identity === undefined
  ) {
    for (const line of renderReport({
      findings: pre.findings,
      verdict: pre.verdict,
    }))
      log(line);
    log("\nABORTED: the preflight did not pass, so NO test was run.");
    return { verdict: "ABORTED" };
  }
  log(
    "Preflight PASSED (identity, account rights, visible databases, schema, date band).",
  );

  // ---- 4. InnoDB ----
  const engines = await readEngines(connection);
  const capabilities = new Set(["db"]);
  if (engines.ok) {
    capabilities.add("rollback-safe");
    log("InnoDB check: all six tables use InnoDB.");
  } else {
    log("InnoDB check FAILED. Rollback-only tests will be skipped:");
    for (const problem of engines.problems) log(`  ${problem}`);
  }

  // ---- 5. activate the guard, then load the test files ----
  activateE3Runner({ settings, run, identityVerified: true }, holder);
  const registry = createRegistry();
  const files = findFiles();
  if (files.length === 0) {
    log(
      "\nABORTED: no *.e3.js test files were found, so nothing was executed.",
    );
    return { verdict: "ABORTED" };
  }
  for (const file of files) {
    const module = await importFile(file);
    if (typeof module?.register !== "function")
      throw new Error(`${file} does not export a register(registry) function.`);
    module.register(registry);
  }

  // ---- 6. run (Tier 1 only) ----
  log(`\nRunning ${registry.size} test(s) from: ${files.join(", ")}`);
  const context = {
    capabilities,
    connection,
    run,
    window: createDateWindow(run),
    engines,
  };
  const results = await runTests(registry, {
    context,
    tiers: ["rolled-back"],
    secrets: [password],
  });
  for (const line of renderTestReport(results)) log(line);
  return { verdict: summarize(results).ok ? "PASSED" : "FAILED", results };
}
