// Tests for the Appointments page and its table / details modal (Appointments integration, Batch 3).
// IMPORTANT: there is no browser or React test setup in this project, so these tests do NOT render React and do NOT
// click anything. They do two things:
//   1. SOURCE-LEVEL guards: they read the source text and check the wiring and the rules we agreed on.
//   2. LOGIC tests: they take the REAL source text of the page's functions (load, save, status change, retry ...)
//      and run it with fake state setters and a fake business layer, so the logic is really executed.
// That a button is on the screen and that the layout looks right still has to be checked by hand in the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Files saved on Windows may use CRLF line endings. Every source text is turned into LF here, so the checks below
// (including the function extraction) behave the same on Windows, macOS and Linux.
const read = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
const page = read("presentation/pages/Appointments.jsx");
const table = read("presentation/components/appointments/AppointmentTable.jsx");
const details = read(
  "presentation/components/appointments/AppointmentDetailsModal.jsx",
);
const form = read(
  "presentation/components/appointments/AppointmentFormModal.jsx",
);
const filtersComponent = read(
  "presentation/components/appointments/AppointmentFilters.jsx",
);
const flat = (text) => text.replace(/\s+/g, " "); // line wrapping by a code formatter must not matter
// Stricter clean-up for call arguments and JSX text: a formatter may also break a call over several lines
// ("fn(\n a,\n b,\n)" -> "fn(a, b)") and write a space between JSX parts as {" "}.
const norm = (text) =>
  text
    .replace(/\{" "\}/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/,?\s+\)/g, ")");
const appointmentFiles = {
  "Appointments.jsx": page,
  "AppointmentTable.jsx": table,
  "AppointmentDetailsModal.jsx": details,
};

// ---------------------------------------------------------------------------------------------------------------
// Wiring (source text)
// ---------------------------------------------------------------------------------------------------------------

test("the page, table and details modal use the API-backed service, not the mock one", () => {
  for (const [name, source] of Object.entries(appointmentFiles)) {
    assert.match(source, /business\/services\/appointmentApiService\.js/, name);
    assert.doesNotMatch(
      source,
      /business\/services\/appointmentService\.js/,
      name,
    );
    assert.doesNotMatch(source, /data\/repositories\//, name); // the presentation layer never talks to the data layer
  }
});

test("the form modal and the filters component do not use the mock service either", () => {
  for (const source of [form, filtersComponent]) {
    assert.doesNotMatch(source, /appointmentService\.js/);
    assert.doesNotMatch(source, /data\/repositories\//);
  }
});

test("the page knows who is logged in and passes the viewer to the business layer", () => {
  assert.match(
    page,
    /import \{ useAuth \} from "\.\.\/context\/AuthContext\.jsx"/,
  );
  assert.match(flat(page), /const \{ user \} = useAuth\(\)/);
  assert.match(
    flat(page),
    /const viewer = \{ role: user\.role, customerId: user\.customerId,? \}/,
  ); // a formatter may add a trailing comma
  assert.match(
    flat(page),
    /getAppointmentList\(viewer\), getFormOptions\(viewer\)/,
  );
});

test("the role is passed to the table and the details modal, and they use it for every action button", () => {
  assert.match(flat(page), /<AppointmentTable[^>]*role=\{user\.role\}/);
  assert.match(flat(page), /<AppointmentDetailsModal[^>]*role=\{user\.role\}/);
  for (const [name, source] of [
    ["table", table],
    ["details", details],
  ]) {
    const code = norm(source); // the calls may be written on one line or over several lines
    assert.match(
      code,
      /getNextStatusAction\(appointment\.status, role\)/,
      name,
    );
    assert.match(code, /canEdit\(appointment\.status, role\)/, name);
    assert.match(code, /canCancel\(appointment\.status, role\)/, name);
    // no call to a helper WITHOUT the role is left behind
    assert.doesNotMatch(
      code,
      /getNextStatusAction\(appointment\.status\)/,
      name,
    );
    assert.doesNotMatch(code, /canEdit\(appointment\.status\)/, name);
    assert.doesNotMatch(code, /canCancel\(appointment\.status\)/, name);
  }
  assert.match(
    table,
    /export default function AppointmentTable\(\{[^}]*\brole\b/,
  );
  assert.match(
    details,
    /export default function AppointmentDetailsModal\(\{[^}]*\brole\b/,
  );
});

test("no delete UI or delete logic exists in the Appointments page or its components", () => {
  for (const [name, source] of Object.entries({
    ...appointmentFiles,
    "AppointmentFormModal.jsx": form,
  })) {
    assert.doesNotMatch(
      source,
      /Trash2|onDelete|deleteAppointment|deleteTarget/,
      name,
    );
    assert.doesNotMatch(source, /Delete/, name);
  }
});

test("the table and details components are used only by the Appointments page", () => {
  const found = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (
        /\.jsx?$/.test(entry) &&
        /AppointmentTable|AppointmentDetailsModal/.test(
          readFileSync(full, "utf8"),
        )
      )
        found.push(entry);
    }
  })(fileURLToPath(new URL("../src", import.meta.url))); // fileURLToPath is Windows-safe (new URL(...).pathname is not)
  assert.deepEqual(found.sort(), [
    "AppointmentDetailsModal.jsx",
    "AppointmentTable.jsx",
    "Appointments.jsx",
  ]);
});

// ---------------------------------------------------------------------------------------------------------------
// Preserved UI (source text)
// ---------------------------------------------------------------------------------------------------------------

test("the search from the header, the summary cards, the filters and the counts line are still connected", () => {
  const code = norm(page); // calls and JSX text may be written on one line or over several lines
  assert.match(page, /useSearchParams/);
  assert.match(flat(page), /searchParams\.get\("search"\) \?\? ""/);
  assert.match(flat(page), /\}, \[searchParams\]\)/); // the filters follow the header search while on this page
  assert.match(code, /getAppointmentSummary\(appointments\)/);
  assert.match(code, /filterAppointments\(appointments, filters\)/);
  assert.match(code, /<AppointmentFilters/);
  for (const label of [
    "Today's Appointments",
    "Pending",
    "In Progress",
    "Completed",
  ])
    assert.match(code, new RegExp(label));
  assert.match(
    code,
    /Showing \{visibleAppointments\.length\} of \{appointments\.length\} appointments/,
  ); // JSX may split the line or use {" "}
});

test("the empty-state messages, the New Appointment button and the cancel dialog wording are unchanged", () => {
  assert.match(
    page,
    /No appointments yet\. Click “New Appointment” to add one\./,
  );
  assert.match(page, /No appointments match your search or filters\./);
  assert.match(page, /onClick=\{openNewForm\}/);
  assert.match(page, /New Appointment/);
  assert.match(page, /title="Cancel appointment\?"/);
  assert.match(page, /confirmLabel="Cancel Appointment"/);
  assert.match(page, /cancelLabel="Keep Appointment"/);
  assert.match(page, /A cancelled appointment cannot be changed afterwards\./);
});

test("the table still shows the same columns, and the status steps still come from the service", () => {
  for (const heading of [
    "Appointment ID",
    "Pet Name",
    "Owner",
    "Service",
    "Date",
    "Time",
    "Price",
    "Status",
    "Actions",
  ]) {
    assert.match(table, new RegExp(`>${heading}<`), heading);
  }
  assert.match(flat(page), /onStatusChange=\{handleStatusChange\}/);
  assert.match(flat(page), /onCancel=\{askToCancel\}/);
});

// ---------------------------------------------------------------------------------------------------------------
// Loading, error with Try again, and the Retry banner (source text)
// ---------------------------------------------------------------------------------------------------------------

test("loading, load error with a Try again button, and the Retry banner are in the page", () => {
  assert.match(page, /Loading appointments\.\.\./);
  assert.match(
    flat(page),
    /<Button variant="secondary" onClick=\{loadAppointments\} ?> Try again <\/Button>/,
  ); // a formatter may wrap the tag
  assert.match(page, /\{refreshProblem && \(/);
  assert.match(page, /onClick=\{retryRefresh\}/);
  assert.match(page, /disabled=\{retryingRefresh\}/);
  assert.match(page, /\{retryingRefresh \? "Retrying\.\.\." : "Retry"\}/);
  assert.match(
    page,
    /The\s+change\s+was\s+saved\s+successfully,\s+but\s+the\s+appointment\s+list\s+could\s+not\s+be\s+refreshed/,
  );
  assert.match(page, /refreshProblem\.retryFailed/);
});

test("the form options and the list are loaded TOGETHER, so a failure of either fails the whole page", () => {
  assert.match(
    flat(page),
    /await Promise\.all\(\[\s*getAppointmentList\(viewer\),\s*getFormOptions\(viewer\),?\s*\]\)/,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// LOGIC tests: the real source of the page's functions, run with fake state and a fake business layer
// ---------------------------------------------------------------------------------------------------------------

// Cuts one top-level function of the page out of its source text (it ends at the first "\n  }\n"; line endings were made LF above).
function functionSource(name) {
  const match = page.match(
    new RegExp(
      `  (?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n`,
    ),
  );
  assert.ok(match, `${name} was not found in Appointments.jsx`);
  return match[0];
}

const FUNCTIONS = [
  "loadAppointments",
  "refreshAfterChange",
  "retryRefresh",
  "showRefusedChange",
  "handleSave",
  "runStatusChange",
  "handleStatusChange",
  "handleConfirmCancel",
];
const VIEWER = { role: "staff", customerId: null };
const LIST = [{ id: 12, pet: "Mochi" }];
const OPTIONS = { pets: [{ id: 7 }], services: [{ id: 3 }] };
const SAVED = "Appointment 12 updated.";

// Builds the page functions with fake state. "log" records what each setter was called with, in order.
// "statusLock" is the page's ref (an object whose .current changes at once). "timers" holds what the page schedules with
// setTimeout (the cooldown), so a test can decide when the time has passed with advance().
function buildPage(overrides = {}) {
  const log = {
    appointments: [],
    options: [],
    loading: [],
    loadError: [],
    notice: [],
    problem: [],
    retrying: [],
    closeForm: 0,
    cancelTarget: [],
  };
  const state = {
    statusLocked: false,
    retryingRefresh: false,
    refreshProblem: null,
    editingAppointment: null,
    cancelTarget: null,
    ...overrides.state,
  };
  const calls = { list: 0, send: [] };
  const statusLock = { current: state.statusLocked };
  const timers = [];
  const scope = {
    viewer: VIEWER,
    statusLock,
    STATUS_COOLDOWN_MS: 600,
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
    },
    SAVE_FAILED_MESSAGE: "Something went wrong while saving. Please try again.",
    getAppointmentList:
      overrides.getAppointmentList ??
      (async () => {
        calls.list += 1;
        return LIST;
      }),
    getFormOptions: overrides.getFormOptions ?? (async () => OPTIONS),
    createAppointment:
      overrides.createAppointment ??
      (async (f) => {
        calls.send.push(["create", f]);
        return { ok: true, appointment: { id: 12 } };
      }),
    updateAppointment:
      overrides.updateAppointment ??
      (async (id, f) => {
        calls.send.push(["update", id, f]);
        return { ok: true, appointment: { id } };
      }),
    changeAppointmentStatus:
      overrides.changeAppointmentStatus ??
      (async (id, status) => {
        calls.send.push(["status", id, status]);
        return { ok: true, appointment: { id, status } };
      }),
    cancelAppointment:
      overrides.cancelAppointment ??
      (async (id) => {
        calls.send.push(["cancel", id]);
        return { ok: true, appointment: { id } };
      }),
    setAppointments: (v) => log.appointments.push(v),
    setOptions: (v) => log.options.push(v),
    setLoading: (v) => log.loading.push(v),
    setLoadError: (v) => log.loadError.push(v),
    setNotice: (v) => log.notice.push(v),
    setRefreshProblem: (v) => log.problem.push(v),
    setCancelTarget: (v) => log.cancelTarget.push(v),
    closeForm: () => {
      log.closeForm += 1;
    },
  };
  // These are "state" values. The page reads them as variables, so they are declared inside the built code.
  const body = `
    let retryingRefresh = state.retryingRefresh, refreshProblem = state.refreshProblem;
    let editingAppointment = state.editingAppointment, cancelTarget = state.cancelTarget;
    const setRetryingRefresh = (v) => { retryingRefresh = v; log.retrying.push(v); };
    ${FUNCTIONS.map(functionSource).join("\n")}
    return { ${FUNCTIONS.join(", ")} };
  `;
  const names = [...Object.keys(scope), "state", "log"];
  const fns = new Function(...names, body)(...Object.values(scope), state, log);
  const advance = () => timers.splice(0).forEach((timer) => timer.fn()); // "the cooldown time has passed"
  return { log, calls, fns, state, statusLock, timers, advance };
}

// ---- load -----------------------------------------------------------------------------------------------------

test("load: the list and the form options are read for the logged-in viewer and stored; loading ends", async () => {
  const { log, fns } = buildPage();
  await fns.loadAppointments();
  assert.deepEqual(log.appointments, [LIST]);
  assert.deepEqual(log.options, [OPTIONS]);
  assert.deepEqual(log.loading, [true, false]);
  assert.deepEqual(log.loadError, [""]);
});

test("load: if the list fails, the whole page shows the error message (and nothing is stored)", async () => {
  const error = Object.assign(
    new Error(
      "Cannot reach the server. Please check that the PetCare backend is running.",
    ),
    { name: "ApiError" },
  );
  const { log, fns } = buildPage({
    getAppointmentList: async () => {
      throw error;
    },
  });
  await fns.loadAppointments();
  assert.deepEqual(log.loadError, ["", error.message]);
  assert.deepEqual(log.appointments, []);
  assert.deepEqual(log.options, []);
  assert.deepEqual(log.loading, [true, false]);
});

test("load: if only the FORM OPTIONS fail, the whole page still fails (no half-usable page)", async () => {
  const error = Object.assign(
    new Error("You do not have permission to do this."),
    { name: "ApiError" },
  );
  const { log, fns } = buildPage({
    getFormOptions: async () => {
      throw error;
    },
  });
  await fns.loadAppointments();
  assert.equal(log.loadError.at(-1), error.message);
  assert.deepEqual(log.appointments, []); // the list that did load is NOT shown
  assert.deepEqual(log.options, []);
});

test("load: an unexpected (non-API) error becomes the generic message", async () => {
  const { log, fns } = buildPage({
    getAppointmentList: async () => {
      throw new TypeError("x is undefined");
    },
  });
  await fns.loadAppointments();
  assert.equal(
    log.loadError.at(-1),
    "Could not load appointments. Please try again.",
  );
});

test("load: Try again clears the old error first and loads again", async () => {
  const { log, calls, fns } = buildPage();
  await fns.loadAppointments();
  await fns.loadAppointments();
  assert.equal(calls.list, 2);
  assert.deepEqual(log.loadError, ["", ""]);
  assert.deepEqual(log.loading, [true, false, true, false]);
});

// ---- save -----------------------------------------------------------------------------------------------------

const FORM = {
  petId: "7",
  serviceId: "3",
  date: "2099-12-05",
  time: "09:30",
  notes: "",
};

test("create: the form goes to createAppointment, the list is refreshed, a success notice is shown and the form closes", async () => {
  const { log, calls, fns } = buildPage();
  const result = await fns.handleSave(FORM);
  assert.deepEqual(result, { ok: true, appointment: { id: 12 } });
  assert.deepEqual(calls.send, [["create", FORM]]);
  assert.deepEqual(log.appointments, [LIST]);
  assert.deepEqual(log.notice, [
    { type: "success", text: "Appointment 12 created." },
  ]);
  assert.equal(log.closeForm, 1);
});

test("edit: the form goes to updateAppointment with the appointment's id, and the notice says updated", async () => {
  const { log, calls, fns } = buildPage({
    state: { editingAppointment: { id: 12 } },
  });
  const result = await fns.handleSave(FORM);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.send, [["update", 12, FORM]]);
  assert.deepEqual(log.notice, [
    { type: "success", text: "Appointment 12 updated." },
  ]);
  assert.equal(log.closeForm, 1);
});

test("a refused save (validation, time conflict ...) is returned to the form: the form stays open and the list is not reloaded", async () => {
  const refused = {
    ok: false,
    errors: {
      general: "That time overlaps appointment 5 (9:00 AM to 10:30 AM).",
    },
  };
  const { log, calls, fns } = buildPage({
    createAppointment: async () => refused,
  });
  const result = await fns.handleSave(FORM);
  assert.deepEqual(result, refused);
  assert.equal(log.closeForm, 0);
  assert.equal(calls.list, 0);
  assert.deepEqual(log.notice, []);
});

test("an unexpected error while saving becomes the generic message inside the form (it does not crash the page)", async () => {
  for (const state of [{}, { editingAppointment: { id: 12 } }]) {
    const boom = async () => {
      throw new RangeError("boom");
    };
    const { log, fns } = buildPage({
      state,
      createAppointment: boom,
      updateAppointment: boom,
    });
    const result = await fns.handleSave(FORM);
    assert.deepEqual(result, {
      ok: false,
      errors: {
        general: "Something went wrong while saving. Please try again.",
      },
    });
    assert.equal(log.closeForm, 0);
  }
});

test("saved OK but the list refresh FAILS: the save is acknowledged (never an error notice), a retry is offered, the form closes", async () => {
  const { log, fns } = buildPage({
    getAppointmentList: async () => {
      throw new Error("network");
    },
  });
  const result = await fns.handleSave(FORM);
  assert.equal(result.ok, true);
  assert.deepEqual(log.problem, [
    { savedText: "Appointment 12 created.", retryFailed: false },
  ]);
  assert.ok(
    log.notice.every((n) => n === null),
    "no error notice may say the save failed",
  );
  assert.equal(log.closeForm, 1);
});

// ---- Retry ----------------------------------------------------------------------------------------------------

test("Retry succeeds: the list is updated, the notice names the saved change, the warning goes away", async () => {
  const problem = { savedText: SAVED, retryFailed: false };
  const { log, fns } = buildPage({ state: { refreshProblem: problem } });
  await fns.retryRefresh();
  assert.deepEqual(log.appointments, [LIST]);
  assert.deepEqual(log.notice, [
    {
      type: "success",
      text: `${SAVED} The appointment list is now up to date.`,
    },
  ]);
  assert.deepEqual(log.problem, [null]);
  assert.deepEqual(log.retrying, [true, false]);
});

test("Retry fails again: the warning stays with retryFailed, and Retry works again afterwards", async () => {
  let attempts = 0;
  const problem = { savedText: SAVED, retryFailed: false };
  const { log, fns } = buildPage({
    state: { refreshProblem: problem },
    getAppointmentList: async () => {
      attempts += 1;
      if (attempts < 2) throw new Error("network");
      return LIST;
    },
  });
  await fns.retryRefresh();
  assert.equal(typeof log.problem[0], "function");
  assert.deepEqual(log.problem[0](problem), {
    savedText: SAVED,
    retryFailed: true,
  });
  assert.deepEqual(log.appointments, []);
  assert.deepEqual(log.retrying, [true, false]);
  await fns.retryRefresh();
  assert.deepEqual(log.appointments, [LIST]);
  assert.equal(log.problem.at(-1), null);
});

test("a second Retry click while a retry is running does nothing", async () => {
  const { log, calls, fns } = buildPage({
    state: {
      refreshProblem: { savedText: SAVED, retryFailed: false },
      retryingRefresh: true,
    },
  });
  await fns.retryRefresh();
  assert.equal(calls.list, 0);
  assert.deepEqual(log.retrying, []);
});

// Right after a status change (or cancel) has finished the lock is STILL held; only after the cooldown has passed is it free.
function assertLockCycle({ statusLock, advance }) {
  assert.equal(
    statusLock.current,
    true,
    "the lock must still be held right after the change finished (cooldown)",
  );
  advance(); // the cooldown time passes
  assert.equal(
    statusLock.current,
    false,
    "the lock must be free again after the cooldown",
  );
}

// ---- status change and cancel ----------------------------------------------------------------------------------

test("status change: the id and new status go to the service, the list is refreshed and the notice names the new status", async () => {
  const { log, calls, fns, statusLock, advance, timers } = buildPage();
  await fns.handleStatusChange({ id: 12 }, "Confirmed");
  assert.deepEqual(calls.send, [["status", 12, "Confirmed"]]);
  assert.deepEqual(log.appointments, [LIST]);
  assert.deepEqual(log.notice, [
    { type: "success", text: "Appointment 12 is now Confirmed." },
  ]);
  assertLockCycle({ statusLock, advance });
});

test("status change refused by the backend (a stale page, or a forbidden step): the error is shown AND the list is refreshed", async () => {
  const message = "A Confirmed appointment cannot be changed to Confirmed.";
  const { log, calls, fns, statusLock, advance, timers } = buildPage({
    changeAppointmentStatus: async () => ({ ok: false, error: message }),
  });
  await fns.handleStatusChange({ id: 12 }, "Confirmed");
  assert.deepEqual(log.notice, [{ type: "error", text: message }]);
  assert.equal(calls.list, 1);
  assert.deepEqual(log.appointments, [LIST]);
  assertLockCycle({ statusLock, advance });
});

test("status change refused AND the refresh fails: the error notice stays and nothing is reported as saved", async () => {
  const { log, fns, statusLock, advance } = buildPage({
    changeAppointmentStatus: async () => ({ ok: false, error: "No." }),
    getAppointmentList: async () => {
      throw new Error("network");
    },
  });
  await fns.handleStatusChange({ id: 12 }, "Confirmed");
  assert.deepEqual(log.notice, [{ type: "error", text: "No." }]);
  assert.deepEqual(log.problem, []);
  assert.deepEqual(log.appointments, []);
  assertLockCycle({ statusLock, advance });
});

test("status change saved but the refresh fails: the Retry banner appears, not an error", async () => {
  const { log, fns, statusLock, advance } = buildPage({
    getAppointmentList: async () => {
      throw new Error("network");
    },
  });
  await fns.handleStatusChange({ id: 12 }, "Completed");
  assert.deepEqual(log.problem, [
    { savedText: "Appointment 12 is now Completed.", retryFailed: false },
  ]);
  assert.ok(log.notice.every((n) => n === null));
});

test("status change: an unexpected error becomes an error notice and the guard is released", async () => {
  const { log, fns, statusLock, advance } = buildPage({
    changeAppointmentStatus: async () => {
      throw new RangeError("boom");
    },
  });
  await fns.handleStatusChange({ id: 12 }, "Confirmed");
  assert.deepEqual(log.notice, [
    {
      type: "error",
      text: "Something went wrong while saving. Please try again.",
    },
  ]);
  assertLockCycle({ statusLock, advance });
});

test("DOUBLE CLICK: a second status click while the first is still being sent does nothing", async () => {
  let release;
  const { log, calls, fns, statusLock, advance, timers } = buildPage({
    // The FIRST request stays pending until release() is called. Any later request would answer at once, so if the
    // guard were missing, the extra requests would be counted below (instead of the test waiting forever).
    changeAppointmentStatus: (id, status) => {
      calls.send.push(["status", id, status]);
      if (calls.send.length > 1)
        return Promise.resolve({ ok: true, appointment: { id, status } });
      return new Promise((resolve) => {
        release = () => resolve({ ok: true, appointment: { id, status } });
      });
    },
  });
  const first = fns.handleStatusChange({ id: 12 }, "Completed");
  await fns.handleStatusChange({ id: 12 }, "Completed"); // the second click, while the first is in flight
  await fns.handleStatusChange({ id: 13 }, "Confirmed"); // another button in the meantime
  assert.equal(calls.send.length, 1); // only ONE request was sent
  release();
  await first;
  assert.deepEqual(log.notice, [
    { type: "success", text: "Appointment 12 is now Completed." },
  ]);
  assertLockCycle({ statusLock, advance });
  // after it has finished, the next click works again
  await fns.handleStatusChange({ id: 14 }, "Confirmed");
  assert.equal(calls.send.length, 2);
});

// ---- REGRESSION: a fast double click must advance the appointment only ONE step -------------------------------
// The bug: Pending -> (click "Confirm") -> Confirmed -> (second quick click, now on the "Start" button) -> In Progress.
// The first request was already finished when the second click arrived, so "is a request still running?" alone was not enough.

// A fake backend that really moves an appointment one step per request, like the real one, so a second request
// would visibly move it a second step.
function steppingBackend(startStatus) {
  const next = {
    Pending: "Confirmed",
    Confirmed: "In Progress",
    "In Progress": "Completed",
  };
  const record = { status: startStatus };
  return {
    record,
    changeAppointmentStatus: async (id) => {
      record.status = next[record.status];
      return { ok: true, appointment: { id, status: record.status } };
    },
  };
}

test("REGRESSION: Confirm clicked twice quickly moves Pending to Confirmed only, never on to In Progress", async () => {
  const backend = steppingBackend("Pending");
  const { calls, fns, advance } = buildPage({
    changeAppointmentStatus: async (id, status) => {
      calls.send.push(["status", id, status]);
      return backend.changeAppointmentStatus(id);
    },
  });
  await fns.handleStatusChange({ id: 12 }, "Confirmed"); // 1st click: the whole change finishes, the list is refreshed
  await fns.handleStatusChange({ id: 12 }, "In Progress"); // 2nd click, a moment later, lands on the new "Start" button
  assert.equal(calls.send.length, 1, "only ONE status request may be sent");
  assert.equal(
    backend.record.status,
    "Confirmed",
    "the appointment must advance by exactly one step",
  );
  advance();
});

test("REGRESSION: two clicks in the SAME instant (before the page could re-render) send only one request", async () => {
  const backend = steppingBackend("Pending");
  const { calls, fns } = buildPage({
    changeAppointmentStatus: async (id, status) => {
      calls.send.push(["status", id, status]);
      return backend.changeAppointmentStatus(id);
    },
  });
  // No "await" between the two calls: nothing has re-rendered, so only an immediately-changing lock can stop the second one.
  const first = fns.handleStatusChange({ id: 12 }, "Confirmed");
  const second = fns.handleStatusChange({ id: 12 }, "Confirmed");
  await Promise.all([first, second]);
  assert.equal(calls.send.length, 1);
  assert.equal(backend.record.status, "Confirmed");
});

test("REGRESSION: three rapid clicks (Confirm, Start, Complete) still advance only one step", async () => {
  const backend = steppingBackend("Pending");
  const { calls, fns } = buildPage({
    changeAppointmentStatus: async (id, status) => {
      calls.send.push(["status", id, status]);
      return backend.changeAppointmentStatus(id);
    },
  });
  await fns.handleStatusChange({ id: 12 }, "Confirmed");
  await fns.handleStatusChange({ id: 12 }, "In Progress");
  await fns.handleStatusChange({ id: 12 }, "Completed");
  assert.equal(calls.send.length, 1);
  assert.equal(backend.record.status, "Confirmed");
});

test("normal use still works: after the cooldown the next step (Start) goes through, one step at a time", async () => {
  const backend = steppingBackend("Pending");
  const { log, calls, fns, advance } = buildPage({
    changeAppointmentStatus: async (id, status) => {
      calls.send.push(["status", id, status]);
      return backend.changeAppointmentStatus(id);
    },
  });
  await fns.handleStatusChange({ id: 12 }, "Confirmed");
  advance(); // the cooldown has passed
  await fns.handleStatusChange({ id: 12 }, "In Progress");
  assert.equal(calls.send.length, 2);
  assert.equal(backend.record.status, "In Progress");
  assert.deepEqual(log.notice.at(-1), {
    type: "success",
    text: "Appointment 12 is now In Progress.",
  });
});

test("a cancel right after a status change is ignored too, and works once the cooldown has passed", async () => {
  const { calls, fns, advance } = buildPage({
    state: { cancelTarget: { id: 12 } },
  });
  await fns.handleStatusChange({ id: 12 }, "Confirmed");
  await fns.handleConfirmCancel(); // too soon
  assert.deepEqual(calls.send, [["status", 12, "Confirmed"]]);
  advance();
  await fns.handleConfirmCancel();
  assert.deepEqual(calls.send, [
    ["status", 12, "Confirmed"],
    ["cancel", 12],
  ]);
});

test("the cooldown is also applied after a REFUSED change and after an unexpected error (the lock is never stuck)", async () => {
  for (const send of [
    async () => ({ ok: false, error: "No." }),
    async () => {
      throw new RangeError("boom");
    },
  ]) {
    const { calls, fns, statusLock, advance } = buildPage({
      changeAppointmentStatus: send,
    });
    await fns.handleStatusChange({ id: 12 }, "Confirmed");
    assert.equal(statusLock.current, true);
    await fns.handleStatusChange({ id: 12 }, "Confirmed"); // too soon: ignored
    assert.equal(calls.list, 1); // no second refresh either
    advance();
    assert.equal(statusLock.current, false);
  }
});

test("the lock is a ref that is taken BEFORE the first await, not a state value", () => {
  const source = functionSource("runStatusChange");
  const take = source.indexOf("statusLock.current = true");
  assert.ok(
    take > 0 && source.indexOf("if (statusLock.current) return") < take,
    "the lock is checked, then taken",
  );
  assert.ok(
    take < source.indexOf("await "),
    "the lock must be taken before anything is awaited",
  );
  assert.match(flat(page), /const statusLock = useRef\(false\)/);
  assert.doesNotMatch(page, /statusBusy|setStatusBusy/); // the old state-based flag is gone
  assert.match(
    flat(functionSource("handleConfirmCancel")),
    /if \(statusLock\.current\) return/,
  );
});

test("the cooldown is released by a timer of a sensible length (long enough for a double click, short enough not to be noticed)", () => {
  const ms = Number(page.match(/const STATUS_COOLDOWN_MS = (\d+);/)?.[1]);
  assert.ok(ms >= 400 && ms <= 1500, `STATUS_COOLDOWN_MS is ${ms}`);
  assert.match(
    flat(functionSource("runStatusChange")),
    /finally \{ setTimeout\(\(\) => \{ statusLock\.current = false; \}, STATUS_COOLDOWN_MS\); \}/,
  );
});

test("cancel: the dialog closes, the cancel goes to the service, and the notice says it was cancelled", async () => {
  const { log, calls, fns, statusLock, advance, timers } = buildPage({
    state: { cancelTarget: { id: 12, pet: "Mochi" } },
  });
  await fns.handleConfirmCancel();
  assert.deepEqual(log.cancelTarget, [null]);
  assert.deepEqual(calls.send, [["cancel", 12]]);
  assert.deepEqual(log.notice, [
    { type: "success", text: "Appointment 12 was cancelled." },
  ]);
  assert.deepEqual(log.appointments, [LIST]);
  assertLockCycle({ statusLock, advance });
});

test("cancel refused by the backend: the error is shown and the list is refreshed", async () => {
  const { log, calls, fns, statusLock, advance, timers } = buildPage({
    state: { cancelTarget: { id: 12 } },
    cancelAppointment: async () => ({
      ok: false,
      error: "A Completed appointment cannot be changed to Cancelled.",
    }),
  });
  await fns.handleConfirmCancel();
  assert.deepEqual(log.notice, [
    {
      type: "error",
      text: "A Completed appointment cannot be changed to Cancelled.",
    },
  ]);
  assert.equal(calls.list, 1);
});

test("cancel confirm while another change is being sent does nothing (the dialog stays open)", async () => {
  const { log, calls, fns, statusLock, advance, timers } = buildPage({
    state: { cancelTarget: { id: 12 }, statusLocked: true },
  });
  await fns.handleConfirmCancel();
  assert.deepEqual(log.cancelTarget, []);
  assert.equal(calls.send.length, 0);
  assert.deepEqual(timers, []); // nothing was started, so no cooldown was scheduled
});

// ---------------------------------------------------------------------------------------------------------------
// Scope: customers stay blocked, the mock stays
// ---------------------------------------------------------------------------------------------------------------

test("customer access is still blocked: /appointments is for admin and staff only (Batch 4 is not part of this change)", async () => {
  const { canAccess } =
    await import("../src/business/services/accessService.js");
  assert.equal(canAccess("admin", "/appointments"), true);
  assert.equal(canAccess("staff", "/appointments"), true);
  assert.equal(canAccess("customer", "/appointments"), false);
});

// ---- 8A: the integrated code must not depend on the old mock modules ------------------------------------------------
// A mock module = sample data, the id generator, or one of the old mock repositories / services
// (customerRepository.js, petService.js, ...). The real ones have "Api" in the name (customerApiRepository.js ...).
const MOCK_MODULE =
  /data\/mock\/|data\/database\/idGenerator|\/(appointment|customer|pet|service|transaction)(Repository|Service)\.js$/;

// The paths a source file imports (static, re-exported and dynamic), read from the text so it works without a browser.
async function importedModulesOf(relativePath) {
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(
    new URL(`../src/${relativePath}`, import.meta.url),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .replace(/^\s*\/\/.*$/gm, "");
  const found = [];
  for (const match of text.matchAll(
    /^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm,
  ))
    found.push(match[1]);
  for (const match of text.matchAll(/^\s*import\s+["']([^"']+)["']/gm))
    found.push(match[1]);
  for (const match of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g))
    found.push(match[1]);
  return found;
}

// Checks every listed file: none imports a mock module. Also proves the pattern itself still recognises a mock.
async function assertNoMockImports(files) {
  assert.ok(MOCK_MODULE.test("../../data/repositories/petRepository.js"));
  assert.ok(MOCK_MODULE.test("./transactionService.js"));
  assert.ok(
    MOCK_MODULE.test("../mock/sampleData.js") ||
      MOCK_MODULE.test("../data/mock/sampleData.js"),
  );
  assert.equal(
    MOCK_MODULE.test("../../data/repositories/petApiRepository.js"),
    false,
  );
  for (const file of files) {
    const imports = await importedModulesOf(file);
    assert.ok(
      imports.length > 0,
      `${file}: no imports were found (the check would prove nothing)`,
    );
    for (const path of imports)
      assert.doesNotMatch(path, MOCK_MODULE, `${file} imports ${path}`);
  }
}

// Does this file import something whose path contains one of these pieces?
async function assertImports(file, pieces) {
  const imports = await importedModulesOf(file);
  for (const piece of pieces)
    assert.ok(
      imports.some((path) => path.includes(piece)),
      `${file} should import ${piece}`,
    );
}

test("the Appointments page, its components and its service use the real API code and no mock module", async () => {
  await assertNoMockImports([
    "presentation/pages/Appointments.jsx",
    "presentation/components/appointments/AppointmentDetailsModal.jsx",
    "presentation/components/appointments/AppointmentFilters.jsx",
    "presentation/components/appointments/AppointmentFormModal.jsx",
    "presentation/components/appointments/AppointmentTable.jsx",
    "business/services/appointmentApiService.js",
  ]);
  await assertImports("presentation/pages/Appointments.jsx", [
    "appointmentApiService.js",
  ]);
});
