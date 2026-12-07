// E3 RUN CONTEXT: identifies ONE run of the real-MySQL tests, and everything that run creates.
//
// This file is PURE (Batch A): it opens no connection, reads no file, writes no file and never touches process.env.
// It only builds text and keeps lists in memory.
//
// WHY: the test database may already hold other rows (yours, or from earlier runs). So we never assume it is empty and
// never guess which rows are ours. Every record a run creates is TAGGED with the run id, and its numeric id is written
// into a manifest, so "ours" always means: tagged with THIS run id AND listed in THIS run's manifest.
//
// IMPORTANT (later batches): each run creates additional tagged rows that STAY in petcare_test. There is no automatic
// cleanup.
import { randomBytes } from "node:crypto";

// e3r-<UTC date and time YYYYMMDDHHMMSS>-<6 random hex digits>, for example e3r-20261201082800-a1b2c3
export const RUN_ID_PATTERN = /^e3r-\d{14}-[0-9a-f]{6}$/;
// The start of any tagged text of ANY E3 run, for example "E3R-20261201082800-A1B2C3 Customer One"
export const TAG_PATTERN = /^E3R-\d{14}-[0-9A-F]{6}(?: |$)/;
// Tagged e-mail addresses end with this. ".invalid" can never be a real address.
export const EMAIL_DOMAIN = "e3.invalid";
// The only tables a manifest may list.
export const MANIFEST_TABLES = Object.freeze([
  "users",
  "customers",
  "pets",
  "services",
  "appointments",
  "transactions",
]);

// Column lengths are NOT known yet (there is no schema file in the project). This is a cautious limit until
// the schema has been reviewed in a later batch.
export const DEFAULT_MAX_TEXT_LENGTH = 50;

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

// now:    a Date (the tests hand in a fixed one)
// random: returns exactly 6 lowercase hex digits (the tests hand in a fixed one)
export function createRunContext({
  now = new Date(),
  random = () => randomBytes(3).toString("hex"),
} = {}) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime()))
    throw new Error("createRunContext needs a valid Date.");
  const hex = random();
  if (typeof hex !== "string" || !/^[0-9a-f]{6}$/.test(hex))
    throw new Error("createRunContext needs 6 lowercase hex digits.");

  const stamp = now.toISOString().replace(/\D/g, "").slice(0, 14); // UTC, so it does not depend on the computer's zone
  return Object.freeze({
    runId: `e3r-${stamp}-${hex}`,
    tag: `E3R-${stamp}-${hex.toUpperCase()}`,
  });
}

function assertRun(run) {
  if (
    run === null ||
    typeof run !== "object" ||
    !RUN_ID_PATTERN.test(run.runId) ||
    typeof run.tag !== "string"
  ) {
    throw new Error("A run context made by createRunContext() is required.");
  }
  if (run.tag !== `E3R-${run.runId.slice(4).toUpperCase()}`)
    throw new Error("The run context is inconsistent.");
}

// ---------------------------------------------------------------------------
// Tagged text
// ---------------------------------------------------------------------------

// A name for a customer, pet or service: "E3R-20261201082800-A1B2C3 Pet One".
// The label may only use letters, digits, space, dot, dash and underscore, so it can never hide anything odd.
export function taggedName(
  run,
  label,
  { maxLength = DEFAULT_MAX_TEXT_LENGTH } = {},
) {
  assertRun(run);
  if (
    typeof label !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,29}$/.test(label)
  ) {
    throw new Error(
      "A tag label must be 1 to 30 letters, digits, spaces, dots, dashes or underscores.",
    );
  }
  const text = `${run.tag} ${label}`;
  if (text.length > maxLength)
    throw new Error(
      `The tagged text is ${text.length} characters, more than the limit of ${maxLength}.`,
    );
  return text;
}

// An e-mail address for a test account: "e3r-20261201082800-a1b2c3-admin@e3.invalid".
export function taggedEmail(run, label) {
  assertRun(run);
  if (typeof label !== "string" || !/^[a-z0-9][a-z0-9-]{0,19}$/.test(label)) {
    throw new Error(
      "An e-mail label must be 1 to 20 lowercase letters, digits or dashes.",
    );
  }
  return `${run.runId}-${label}@${EMAIL_DOMAIN}`;
}

// The note saved on a test appointment: just the tag (plus a short label when given).
export function taggedNote(run, label) {
  return label === undefined
    ? (assertRun(run), run.tag)
    : taggedName(run, label, { maxLength: 100 });
}

// True only when the text belongs to THIS run (the tag at the very start, then a space or the end).
export function textBelongsToRun(run, text) {
  assertRun(run);
  return (
    typeof text === "string" &&
    (text === run.tag || text.startsWith(`${run.tag} `))
  );
}

// True only when the e-mail address belongs to THIS run.
export function emailBelongsToRun(run, email) {
  assertRun(run);
  return (
    typeof email === "string" &&
    email.startsWith(`${run.runId}-`) &&
    email.endsWith(`@${EMAIL_DOMAIN}`)
  );
}

// True when the text carries the tag of ANY E3 run (used to tell "ours (some run)" from "not ours at all").
export function looksLikeE3Text(text) {
  return typeof text === "string" && TAG_PATTERN.test(text);
}

// ---------------------------------------------------------------------------
// The date window
// ---------------------------------------------------------------------------

function formatDate(utcMs) {
  return new Date(utcMs).toISOString().slice(0, 10);
}

// Appointments are booked on a run-specific block of far-future days (years 2090 to 2099), so a test appointment
// cannot collide with a real one. The shop has ONE groomer, so an existing appointment on the day before or after the
// block could still cause a false conflict: clashCheckFrom / clashCheckTo are the days a later read-only preflight
// must find EMPTY before anything is written. spanDays = how many days after startDate the tests may use.
export function createDateWindow(run, { spanDays = 7 } = {}) {
  assertRun(run);
  if (!Number.isInteger(spanDays) || spanDays < 0 || spanDays > 10)
    throw new Error("spanDays must be a whole number from 0 to 10.");

  const n = parseInt(run.runId.slice(-6), 16);
  const year = 2090 + (n % 10);
  const month = 1 + (Math.floor(n / 16) % 12);
  const day = 1 + (Math.floor(n / 256) % 15); // 1..15, plus at most 10 days stays inside the month
  const start = Date.UTC(year, month - 1, day);
  const DAY = 24 * 60 * 60 * 1000;

  return Object.freeze({
    startDate: formatDate(start),
    endDate: formatDate(start + spanDays * DAY),
    clashCheckFrom: formatDate(start - DAY),
    clashCheckTo: formatDate(start + (spanDays + 1) * DAY),
    // offset 0..spanDays -> a date inside the window
    dateAt(offset) {
      if (!Number.isInteger(offset) || offset < 0 || offset > spanDays)
        throw new Error(
          `The day offset must be a whole number from 0 to ${spanDays}.`,
        );
      return formatDate(start + offset * DAY);
    },
  });
}

// ---------------------------------------------------------------------------
// The manifest: the exact ids this run created. In memory only (nothing is written to a file in Batch A).
// ---------------------------------------------------------------------------

export function createManifest(run) {
  assertRun(run);
  const ids = Object.fromEntries(MANIFEST_TABLES.map((table) => [table, []]));

  function listFor(table) {
    if (!MANIFEST_TABLES.includes(table))
      throw new Error(
        `"${String(table).slice(0, 30)}" is not a table a manifest may list.`,
      );
    return ids[table];
  }

  return {
    runId: run.runId,
    // Remembers that this run created row "id" of "table". The id must be a positive whole number, listed once.
    record(table, id) {
      const list = listFor(table);
      if (!Number.isSafeInteger(id) || id < 1)
        throw new Error("A manifest id must be a positive whole number.");
      if (list.includes(id))
        throw new Error(`${table} id ${id} is already in the manifest.`);
      list.push(id);
    },
    has(table, id) {
      return listFor(table).includes(id);
    },
    ids(table) {
      return [...listFor(table)];
    },
    counts() {
      return Object.fromEntries(
        MANIFEST_TABLES.map((table) => [table, ids[table].length]),
      );
    },
    toJSON() {
      return {
        runId: run.runId,
        tables: Object.fromEntries(
          MANIFEST_TABLES.map((table) => [table, [...ids[table]]]),
        ),
      };
    },
  };
}
