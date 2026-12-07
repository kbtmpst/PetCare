// E3 SAFETY GUARD: the rules that decide whether the real-MySQL integration tests may run at all.
//
// This file is PURE: it imports nothing, reads no file, opens no connection and never touches process.env by itself.
// It only looks at the values you hand to it and answers with a list of problems (an empty list means "safe").
// That is why it can be tested offline (see e3/safetyGuard.selftest.js).
//
// The rules are an ALLOWLIST: only the exact values below are accepted. Anything else is refused, including
// look-alikes such as "PETCARE_TEST", "petcare_test " (with a space) or "petcare_test2".
//
// Nothing in here ever puts the password into a message. Messages may show the non-secret settings
// (database name, user name, host) so you can see what was wrong.

export const E3_ALLOWED = Object.freeze({
  database: "petcare_test", // the ONLY database the E3 tests may use
  user: "petcare_e3_test", // the dedicated restricted account (never root)
  account: "petcare_e3_test@localhost", // what MySQL's CURRENT_USER() must answer
  hosts: Object.freeze(["localhost", "127.0.0.1"]), // MySQL must run on this computer
  clientHosts: Object.freeze(["localhost", "127.0.0.1", "::1"]), // where MySQL says the connection came from
  timezone: "+08:00",
  defaultHost: "localhost",
  defaultPort: 3306,
  minimumMysqlVersion: "8.0.16", // FOR UPDATE OF and CHECK constraints need MySQL 8
});

// The shell variables the E3 runner refuses to inherit when they hold a DIFFERENT value than the allowed one.
const NON_SECRET_VARIABLES = [
  "DB_NAME",
  "DB_USER",
  "DB_HOST",
  "DB_PORT",
  "DB_TIMEZONE",
];

// Shows a setting inside an error message: short, quoted, and safe for non-text values.
function show(value) {
  if (typeof value !== "string")
    return `(${value === null ? "null" : typeof value})`;
  const text = value.length > 40 ? `${value.slice(0, 40)}...` : value;
  return JSON.stringify(text);
}

const isSet = (value) => value !== undefined && value !== "";

// ---------------------------------------------------------------------------
// 1. The settings the runner is about to use
// ---------------------------------------------------------------------------

// settings = { host, port, user, database, timezone, password }
// requirePassword: true when the password must be present (it is typed at the hidden prompt).
// Returns { ok, problems }. The password VALUE is never part of a problem text.
export function checkE3Settings(settings, { requirePassword = false } = {}) {
  const problems = [];
  const s = settings !== null && typeof settings === "object" ? settings : {};

  if (s.database !== E3_ALLOWED.database) {
    problems.push(
      `The database must be exactly "${E3_ALLOWED.database}" (got ${show(s.database)}).`,
    );
  }
  if (typeof s.host !== "string" || !E3_ALLOWED.hosts.includes(s.host)) {
    problems.push(
      `The MySQL host must be exactly "localhost" or "127.0.0.1" (got ${show(s.host)}).`,
    );
  }
  if (s.user !== E3_ALLOWED.user) {
    const hint =
      typeof s.user === "string" && s.user.toLowerCase() === "root"
        ? " The root account is never allowed."
        : "";
    problems.push(
      `The MySQL user must be exactly "${E3_ALLOWED.user}" (got ${show(s.user)}).${hint}`,
    );
  }
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) {
    problems.push(
      `The MySQL port must be a whole number from 1 to 65535 (got ${show(typeof s.port === "number" ? String(s.port) : s.port)}).`,
    );
  }
  if (s.timezone !== E3_ALLOWED.timezone) {
    problems.push(
      `The time zone must be exactly "${E3_ALLOWED.timezone}" (got ${show(s.timezone)}).`,
    );
  }
  if (
    requirePassword &&
    (typeof s.password !== "string" || s.password.length === 0)
  ) {
    problems.push("A password is required. It is typed at the hidden prompt.");
  }

  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------------------
// 2. The shell the runner was started from
// ---------------------------------------------------------------------------

// env = process.env (or a copy). The runner supplies every database setting itself, so it refuses to start when
// the shell already holds a DIFFERENT value (a leftover "DB_NAME=petcare" must never be silently mixed in).
// The password must never come from the environment: it is typed at the hidden prompt.
export function checkShellEnvironment(env, settings) {
  const problems = [];
  const source = env !== null && typeof env === "object" ? env : {};
  const expected = {
    DB_NAME: settings.database,
    DB_USER: settings.user,
    DB_HOST: settings.host,
    DB_PORT: String(settings.port),
    DB_TIMEZONE: settings.timezone,
  };

  for (const name of NON_SECRET_VARIABLES) {
    if (isSet(source[name]) && source[name] !== expected[name]) {
      problems.push(
        `The shell already sets ${name} to ${show(source[name])}, which is not the E3 value ${show(expected[name])}. ` +
          `Open a fresh terminal (or clear ${name}) and run again.`,
      );
    }
  }
  if (isSet(source.DB_PASSWORD)) {
    problems.push(
      "DB_PASSWORD is set in the shell. The E3 runner never takes the password from the environment: " +
        "clear it and type the password at the hidden prompt instead.",
    );
  }
  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------------------
// 3. What the MySQL server says about itself (checked right after connecting)
// ---------------------------------------------------------------------------

// "8.0.46" or "8.0.46-0ubuntu0.22.04.1" -> { major: 8, minor: 0, patch: 46, isMariaDb: false }. null when unreadable.
export function parseMysqlVersion(text) {
  if (typeof text !== "string") return null;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    isMariaDb: /mariadb/i.test(text),
  };
}

export function checkMysqlVersion(text) {
  const parsed = parseMysqlVersion(text);
  if (parsed === null)
    return [`The MySQL version could not be read (got ${show(text)}).`];
  if (parsed.isMariaDb)
    return [
      `MariaDB is not supported (got ${show(text)}). The E3 tests need MySQL ${E3_ALLOWED.minimumMysqlVersion} or newer.`,
    ];

  const [minMajor, minMinor, minPatch] = E3_ALLOWED.minimumMysqlVersion
    .split(".")
    .map(Number);
  const isOldEnough =
    parsed.major > minMajor ||
    (parsed.major === minMajor &&
      (parsed.minor > minMinor ||
        (parsed.minor === minMinor && parsed.patch >= minPatch)));
  return isOldEnough
    ? []
    : [
        `MySQL ${E3_ALLOWED.minimumMysqlVersion} or newer is required (got ${show(text)}).`,
      ];
}

// identity = { database, account, sessionUser, version } as MySQL reports it:
//   database    = DATABASE()
//   account     = CURRENT_USER()  (the account MySQL really logged us in as)
//   sessionUser = USER()          (user name and the host the connection came from)
//   version     = VERSION()
// Returns { ok, problems }.
export function checkServerIdentity(identity, settings) {
  const problems = [];
  const i = identity !== null && typeof identity === "object" ? identity : {};

  if (i.database !== settings.database || i.database !== E3_ALLOWED.database) {
    problems.push(
      `MySQL says the connected database is ${show(i.database)}, not "${E3_ALLOWED.database}".`,
    );
  }
  if (i.account !== E3_ALLOWED.account) {
    problems.push(
      `MySQL says the connected account is ${show(i.account)}, not "${E3_ALLOWED.account}".`,
    );
  }

  const sessionUser = typeof i.sessionUser === "string" ? i.sessionUser : "";
  const at = sessionUser.lastIndexOf("@");
  const sessionName = at === -1 ? sessionUser : sessionUser.slice(0, at);
  const clientHost = at === -1 ? "" : sessionUser.slice(at + 1);
  if (sessionName !== E3_ALLOWED.user) {
    problems.push(
      `MySQL says the session user is ${show(sessionName)}, not "${E3_ALLOWED.user}".`,
    );
  }
  if (!E3_ALLOWED.clientHosts.includes(clientHost)) {
    problems.push(
      `MySQL says the connection came from ${show(clientHost)}, which is not this computer (localhost, 127.0.0.1 or ::1).`,
    );
  }

  problems.push(...checkMysqlVersion(i.version));
  return { ok: problems.length === 0, problems };
}

// A short, secret-free description of the settings, for the runner to print.
export function describeSettings(settings) {
  return [
    `database : ${settings.database}`,
    `user     : ${settings.user}`,
    `host     : ${settings.host}`,
    `port     : ${settings.port}`,
    `time zone: ${settings.timezone}`,
  ];
}
