// E3 GUARD: makes sure E3 test files only run INSIDE the E3 runner.
//
// How it works:
//   1. The runner (a later batch adds its "--run" mode) calls activateE3Runner(...) ONLY after every safety check and
//      the identity check have passed. That leaves one frozen, non-removable record on the process.
//   2. Every E3 test file starts with:  import "./helpers/requireE3Runner.js";
//      which calls assertE3RunnerActive(). Without the record it throws, so the file stops before doing anything.
//
// So `npm test`, `node --test`, or `node e3/appointments.e3.js` typed by hand all refuse.
//
// This file is PURE: it opens no connection, reads no file and never reads server/.env. It only looks at the values it
// is given (and, in assertE3RunnerActive, at process.env for the NON-secret names DB_NAME, DB_USER, DB_PASSWORD).
//
// Honest limit: this stops ACCIDENTS (running the wrong command). Code that wants to fake the record could. It is a
// seat belt, not a vault: MySQL's own privileges for the E3 account are the real last line of defense.
import { E3_ALLOWED, checkE3Settings } from "./safetyGuard.js";
import { RUN_ID_PATTERN } from "./runContext.js";

// The record is stored under this key. Symbol.for makes it the same key in every module of the process.
export const RUNNER_FLAG = Symbol.for("petcare.e3.runner");

const HOW_TO_RUN =
  "E3 test files can only run through the E3 runner (node e3/run.js, in the batch that adds it). Nothing was started.";

export class E3GuardError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = "E3GuardError";
    this.problems = problems;
  }
}

// Called by the runner, after the safety checks and the identity check passed.
//   settings:         what the runner uses (database, user, host, port, time zone). The password is not needed here.
//   run:              the run context from createRunContext()
//   identityVerified: must be exactly true (the runner sets it after verifyDatabaseIdentity succeeded)
// "holder" is where the record is stored (the process by default). Only the self-tests pass a different one.
export function activateE3Runner(
  { settings, run, identityVerified },
  holder = globalThis,
) {
  const check = checkE3Settings(settings, { requirePassword: false });
  if (!check.ok)
    throw new E3GuardError(
      "The E3 runner cannot be activated with these settings.",
      check.problems,
    );
  if (identityVerified !== true)
    throw new E3GuardError(
      "The E3 runner cannot be activated before the database identity is verified.",
    );
  if (
    run === null ||
    typeof run !== "object" ||
    !RUN_ID_PATTERN.test(run.runId)
  ) {
    throw new E3GuardError(
      "The E3 runner cannot be activated without a valid run id.",
    );
  }
  if (Object.prototype.hasOwnProperty.call(holder, RUNNER_FLAG))
    throw new E3GuardError("The E3 runner is already active in this process.");

  const record = Object.freeze({
    runId: run.runId,
    database: settings.database,
    user: settings.user,
  });
  // Not writable, not configurable, not listed: it cannot be replaced or removed afterwards.
  Object.defineProperty(holder, RUNNER_FLAG, {
    value: record,
    writable: false,
    configurable: false,
    enumerable: false,
  });
  return record;
}

// Called at the top of every E3 test file. Returns the record, or throws E3GuardError (the file then never runs).
export function assertE3RunnerActive({
  env = process.env,
  holder = globalThis,
} = {}) {
  const record = Object.prototype.hasOwnProperty.call(holder, RUNNER_FLAG)
    ? holder[RUNNER_FLAG]
    : undefined;
  if (record === undefined) throw new E3GuardError(HOW_TO_RUN);

  const problems = [];
  if (!Object.isFrozen(record))
    problems.push("The runner record is not frozen.");
  if (record.database !== E3_ALLOWED.database)
    problems.push(
      `The runner record names a database other than "${E3_ALLOWED.database}".`,
    );
  if (record.user !== E3_ALLOWED.user)
    problems.push(
      `The runner record names a user other than "${E3_ALLOWED.user}".`,
    );
  if (typeof record.runId !== "string" || !RUN_ID_PATTERN.test(record.runId))
    problems.push("The runner record has no valid run id.");

  // Defense in depth: the process environment must still hold exactly the E3 values.
  if (env.DB_NAME !== E3_ALLOWED.database)
    problems.push(`DB_NAME is not "${E3_ALLOWED.database}".`);
  if (env.DB_USER !== E3_ALLOWED.user)
    problems.push(`DB_USER is not "${E3_ALLOWED.user}".`);
  if (env.DB_PASSWORD !== undefined)
    problems.push(
      "DB_PASSWORD is set in the environment (the runner removes it right after loading the configuration).",
    );

  if (problems.length > 0)
    throw new E3GuardError(
      "The E3 runner state is not safe, so this E3 file was stopped.",
      problems,
    );
  return record;
}
