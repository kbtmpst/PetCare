# E3: real-MySQL integration tests (Step 1: safety checks only)

This folder will hold the tests that run the Appointments API against a **real MySQL database**.
The normal tests (`npm test`) use fakes and never touch MySQL. E3 is different, so it has strict safety rules.

**Step 1 (this step) only builds the safety layer.** It does **not** run any tests, create any records or delete anything yet.

## The safety rules (all of them are checked before anything else happens)

| Rule          | Allowed value                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| Database      | exactly `petcare_test` (nothing else, not even `PETCARE_TEST` or `petcare_test2`)                     |
| MySQL user    | exactly `petcare_e3_test` (never `root`)                                                              |
| MySQL host    | exactly `localhost` or `127.0.0.1`                                                                    |
| Time zone     | exactly `+08:00`                                                                                      |
| MySQL version | MySQL 8.0.16 or newer (MariaDB is refused)                                                            |
| Password      | typed at a **hidden prompt**. Never read from a file or from the environment. Never printed or saved. |

Your real database, `petcare`, is never used. The E3 account also has no rights on it, so MySQL itself would refuse.

## Commands (run them from the `server` folder)

```
node e3/run.js --check-only
```

Works **offline**. It checks the rules above and the isolated environment, and loads the app's configuration file
without any password. It does **not** connect to MySQL and does **not** ask for a password.

```
node e3/run.js --verify-only
```

Does the same checks, then asks for the password (typing is hidden), connects to MySQL **once**, and asks one read-only question:
which database, account, host and version is this? It continues only if the answers are exactly right.
Then it proves the password reaches the app's configuration (see "How the password reaches the app" below).
It never inserts, updates or deletes anything, creates no database pool, and does no clean-up.

```
node --test e3/safetyGuard.selftest.js
```

Runs the offline self-tests of the safety layer. They use fake connections and never touch MySQL.
They are **not** part of `npm test` (their file name is not one that `node --test` finds on its own).

Options for the two modes: `--host=localhost` (default) or `--host=127.0.0.1`, and `--port=3306` (default).

### What a refusal looks like

The runner stops with `REFUSED:` and lists what is wrong, for example a wrong database name, a host that is not this
computer, a leftover `DB_NAME=petcare` in your terminal, or a `DB_PASSWORD` set in your terminal.
Messages never contain the password. To fix a "terminal is not clean" refusal, open a fresh terminal.

## How `server/.env` is kept out of it

The existing `src/config/env.js` calls `dotenv.config()`, and dotenv would read your `server/.env` file.
We must not change `env.js`, so the E3 runner works around it **inside its own process only**:

1. It sets every setting itself (allowed values, plus a random throwaway login secret that is never printed).
2. It tells Node to hand out a harmless stand-in whenever something imports `dotenv`. The stand-in reads no file.
3. Before loading anything of PetCare's, it **proves** the stand-in is active. If the proof fails, it stops.
4. After `env.js` loads, it checks that `env.js` really used the stand-in and ended up with exactly the E3 values.

Your normal server (`npm run dev`) is not affected: this only happens inside `node e3/run.js`.

No PetCare module (config, database pool, app, repositories) is loaded until all safety checks have passed.

## How the password reaches the app

The app's `src/config/env.js` reads `DB_PASSWORD` once, when it is first loaded, and the database pool copies it from there.
So the runner hands the password over like this, and only in `--verify-only` (and later, the real test run):

1. You type it at the hidden prompt. It is held in memory only.
2. The identity check passes (right database, account, host, version).
3. Only then is `DB_PASSWORD` set in this process's environment, `env.js` is loaded (it captures the password),
   and `DB_PASSWORD` is **removed again immediately**, even if loading failed.
4. The runner checks `env.js` holds exactly the password you typed, without ever printing it.

It is never written to `.env` or any file, never printed, and never left in the environment, so nothing started later can inherit it.
The tests will run inside this same process (no child processes). `env.js` can only be loaded once per run.
Honest limit: a copy of the password stays in this process's memory while it runs (JavaScript cannot wipe it).

## Files

| File                          | What it does                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `run.js`                      | The entry point. Reads the command, runs the checks in the right order, prints what it did.                                                    |
| `helpers/safetyGuard.js`      | The rules. Pure functions: no files, no connections.                                                                                           |
| `helpers/e3Environment.js`    | Builds the isolated environment, keeps `.env` out, does the single identity check and the password hand-over.                                  |
| `helpers/preflightQueries.js` | Batch B. The fixed list of read-only questions, what the six tables must look like, and the rules that judge the answers. Pure: no connection. |
| `helpers/preflight.js`        | Batch B. Sends those questions inside a read-only transaction, checks the app's own pool, and prints the report.                               |
| `safetyGuard.selftest.js`     | Offline self-tests for the two helpers and the runner.                                                                                         |
| `preflight.selftest.js`       | Offline self-tests for the preflight (a fake database, no MySQL).                                                                              |
| `README.md`                   | This file.                                                                                                                                     |

## The read-only preflight (Batch B)

`node e3/run.js --preflight` (optionally with `--show-ddl`) asks for the password, then LOOKS at the test database. It changes nothing.

- The first question is the identity check. If it is not exactly `petcare_test` and `petcare_e3_test@localhost`, it stops.
- Everything else runs inside `START TRANSACTION READ ONLY` and ends with `ROLLBACK`. Only fixed `SELECT` / `SHOW` texts are sent.
- **UNSAFE** (stops at once): any `DELETE` right, any right broader than SELECT, INSERT and UPDATE on `petcare_test`, a grant it cannot read
  (roles, wildcards, column grants), or the development database `petcare` (or any other application database) being visible.
- **NOT READY**: a missing table, column or enum value, missing rights, or an appointment that E3 did not create inside the reserved
  2090-2099 date band. Appointments tagged by earlier E3 runs are only reported.
- **WARN**: invisible triggers (the account may not see them), strict SQL mode off, a held schedule lock.
- Last, it checks the app's own database pool, created from the E3 settings only (database, account and the +08:00 time zone).
- It prints names and numbers only: never the password, never a raw privilege line, never the contents of a row.

Do not run `--preflight` until you have reviewed the code and approved a MySQL connection.

## The Tier 1 tests (Batch C2): `node e3/run.js --run`

Real MySQL, only `petcare_test`, only inside transactions that are ALWAYS rolled back. Nothing is kept, there is no COMMIT and no cleanup.

1. Same safety checks and hidden password prompt as the other modes.
2. The read-only preflight must PASS (otherwise nothing runs).
3. The six tables must all be InnoDB (otherwise the rollback-only tests are SKIPPED).
4. `tier1.e3.js` runs 8 tests: InnoDB, fixtures and links, foreign keys exist, the ownership trigger (valid and wrong owner, SQLSTATE 45000),
   the payment CHECK constraint, and rollback.
5. The report lists every test as passed, failed or skipped. After every rollback the helper reads the inserted ids back; if any
   row is still there, the whole run stops.

Not implemented: the UPDATE trigger test (the handle can only SELECT and INSERT), conflict tests, HTTP tests, tests that keep rows, cleanup.
`--list` shows the test files. Run the offline self-tests first (`node --test e3/*.selftest.js`); they use a fake database.

## What is NOT here yet

No test fixtures, no clean-up (not even a preview), no integration tests, and no `npm` script.
Each of those comes in a later step and needs its own approval.

## Versions

Reported by the project owner (not checked by the person who wrote these files):
Node 26.13.1, dotenv 18.0.10, mysql2 3.24.6, Express 5.3.0.
The files use only Node's own features (the dotenv work-around uses `module.registerHooks`, with `module.register`
as a fallback for older Node versions) and do not depend on a specific dotenv, mysql2 or Express version.
