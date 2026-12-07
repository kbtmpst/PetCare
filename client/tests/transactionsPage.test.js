// Tests for the Transactions page and its table / details modal / Mark as Paid form (Transactions integration, T6).
// IMPORTANT: there is no browser or React test setup in this project, so these tests do NOT render React and do NOT
// click anything. They do two things:
//   1. SOURCE-LEVEL guards: they read the source text and check the wiring and the rules we agreed on.
//   2. LOGIC tests: they take the REAL source text of the page's functions (load, mark as paid, refund, retry ...)
//      and run it with fake state setters and a fake business layer, so the logic is really executed.
// That a button is on the screen and that the layout looks right still has to be checked by hand in the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canAccess } from "../src/business/services/accessService.js";
import { canRefund } from "../src/business/services/transactionPageService.js";
import { formatCurrency } from "../src/business/utils/format.js";

// Files saved on Windows may use CRLF line endings. Every source text is turned into LF here, so the checks below
// (including the function extraction) behave the same on Windows, macOS and Linux.
const read = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
const page = read("presentation/pages/Transactions.jsx");
const table = read("presentation/components/transactions/TransactionTable.jsx");
const details = read(
  "presentation/components/transactions/TransactionDetailsModal.jsx",
);
const payModal = read("presentation/components/transactions/MarkPaidModal.jsx");
const filtersComponent = read(
  "presentation/components/transactions/TransactionFilters.jsx",
);
const badge = read(
  "presentation/components/transactions/TransactionStatusBadge.jsx",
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
// The strictest clean-up: ALL spaces and line breaks are removed (and a trailing comma before a closing bracket), so the
// check does not care how a code formatter wrapped a line at all. "has(source, text)" = the source contains that text.
const tight = (text) =>
  text
    .replace(/\{" "\}/g, "")
    .replace(/\s+/g, "")
    .replace(/,([)}\]])/g, "$1");
const has = (source, text) => tight(source).includes(tight(text));
const transactionFiles = {
  "Transactions.jsx": page,
  "TransactionTable.jsx": table,
  "TransactionDetailsModal.jsx": details,
  "MarkPaidModal.jsx": payModal,
};

// ---------------------------------------------------------------------------------------------------------------
// Wiring (source text)
// ---------------------------------------------------------------------------------------------------------------

test("the page, table and details modal use the page service, not the mock one", () => {
  for (const [name, source] of Object.entries(transactionFiles)) {
    assert.doesNotMatch(
      source,
      /business\/services\/transactionService\.js/,
      name,
    );
    assert.doesNotMatch(source, /data\/repositories\//, name); // the presentation layer never talks to the data layer
    assert.doesNotMatch(source, /data\/mock|sampleData/, name);
  }
  assert.match(page, /business\/services\/transactionPageService\.js/);
  assert.match(table, /business\/services\/transactionPageService\.js/);
  assert.match(details, /business\/services\/transactionPageService\.js/);
});

test("the page does not import the T4 repository or the T5 service directly (only the page service)", () => {
  for (const [name, source] of Object.entries(transactionFiles)) {
    assert.doesNotMatch(
      source,
      /transactionApiRepository|transactionApiService/,
      name,
    );
  }
});

test("the filters component and the badge are untouched in spirit: no service or repository imports", () => {
  for (const source of [filtersComponent, badge]) {
    assert.doesNotMatch(source, /business\/services\//);
    assert.doesNotMatch(source, /data\/repositories\//);
  }
});

test("the page knows who is logged in and passes the role to the table and the details modal", () => {
  assert.match(
    page,
    /import \{ useAuth \} from "\.\.\/context\/AuthContext\.jsx"/,
  );
  assert.match(flat(page), /const \{ user \} = useAuth\(\)/);
  assert.match(flat(page), /<TransactionTable[^>]*role=\{user\.role\}/);
  assert.match(flat(page), /<TransactionDetailsModal[^>]*role=\{user\.role\}/);
});

test("the Refund button in the table and in the details modal depends on the ROLE, not only on the status", () => {
  for (const [name, source] of [
    ["table", table],
    ["details", details],
  ]) {
    assert.match(norm(source), /canRefund\(transaction\.status, role\)/, name);
    assert.doesNotMatch(
      norm(source),
      /canRefund\(transaction\.status\)/,
      `${name}: a status-only check would show Refund to staff`,
    );
  }
  assert.match(norm(table), /\{ transactions, emptyMessage, role,/);
  assert.match(norm(details), /\{ transaction, role,/);
});

test("the Refund action is only reachable through canRefund (button AND handlers)", () => {
  assert.match(
    norm(page),
    /if \(!canRefund\(transaction\.status, user\.role\)\) return/,
  );
  assert.match(
    norm(page),
    /if \(!canRefund\(target\.status, user\.role\)\) return/,
  );
});

test("customers and staff access: /transactions is for admin and staff only (customers are refused by the route guard)", () => {
  assert.equal(canAccess("admin", "/transactions"), true);
  assert.equal(canAccess("staff", "/transactions"), true);
  assert.equal(canAccess("customer", "/transactions"), false);
  assert.equal(canAccess("owner", "/transactions"), false);
  assert.equal(canAccess(undefined, "/transactions"), false);
  assert.equal(canAccess("staff", "/analytics"), false);
});

test("no delete or create UI, and no get-by-id, exists in the Transactions page or its components", () => {
  for (const [name, source] of Object.entries(transactionFiles)) {
    assert.doesNotMatch(
      source,
      /delete|Trash2|createTransaction|getTransactionById/i,
      name,
    );
  }
});

test("transaction ids are shown plainly: no TRX formatting anywhere, and the titles say 'Transaction 7'", () => {
  for (const [name, source] of Object.entries(transactionFiles))
    assert.doesNotMatch(source, /TRX/, name);
  assert.match(details, /title=\{`Transaction \$\{transaction\.id\}`\}/);
  assert.ok(
    has(
      payModal,
      "Transaction {transaction.id} · {transaction.pet} ({transaction.customer})",
    ),
  );
  assert.ok(
    has(page, "for ${refundTarget.pet} (Transaction ${refundTarget.id})?"),
  );
  assert.ok(has(table, "label={`View transaction ${transaction.id}`}"));
  assert.ok(has(table, "label={`Mark transaction ${transaction.id} as paid`}"));
  assert.ok(has(table, "label={`Refund transaction ${transaction.id}`}"));
  assert.ok(
    has(
      table,
      "<td className={`${tdClass} font-medium`}>{transaction.id}</td>",
    ),
  );
});

test("the details modal still shows the stored service name, the owner, the pet and the dates", () => {
  assert.match(details, /transaction\.service/);
  assert.match(details, /transaction\.customer/);
  assert.match(details, /transaction\.pet/);
  assert.match(details, /transaction\.paidDate/);
  assert.match(details, /transaction\.paymentMethod/);
});

test("the summary cards, the filters, the counts line and the empty-state messages are still connected", () => {
  const text = norm(page);
  for (const label of [
    "Total Revenue",
    "Total Transactions",
    "Pending Payments",
    "Refunded Amount",
  ]) {
    assert.ok(text.includes(`label="${label}"`), label);
  }
  assert.match(text, /getTransactionSummary\(transactions\)/);
  assert.match(text, /filterTransactions\(transactions, filters\)/);
  assert.match(
    text,
    /<TransactionFilters filters=\{filters\} statuses=\{TRANSACTION_STATUSES\}/,
  );
  assert.match(
    text,
    /Showing \{visibleTransactions\.length\} of \{transactions\.length\} transactions/,
  );
  assert.match(
    text,
    /"No transactions yet\. A transaction is created when an appointment is completed\."/,
  );
  assert.match(text, /"No transactions match your search or filters\."/);
  assert.match(text, /grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4/);
});

test("the table still shows the same columns", () => {
  for (const heading of [
    "Transaction ID",
    "Appointment ID",
    "Owner",
    "Pet",
    "Service",
    "Date",
    "Payment Method",
    "Amount",
    "Status",
    "Actions",
  ]) {
    assert.ok(has(table, `>${heading}</th>`), heading);
  }
  assert.ok(has(table, "min-w-[1100px]"));
  assert.ok(has(table, "overflow-x-auto"));
});

test("the Mark as Paid dropdown is filled from the methods the page passes in (Cash, GCash, Card from the service)", () => {
  assert.match(norm(page), /methods=\{PAYMENT_METHODS\}/);
  assert.match(norm(page), /PAYMENT_METHODS,/);
  assert.match(norm(payModal), /methods\.map\(\(method\) =>/);
});

test("loading, load error with a Try again button, and the Retry banner are in the page", () => {
  assert.ok(has(page, "Loading transactions..."));
  assert.ok(has(page, 'role="alert"'));
  assert.ok(
    has(
      page,
      '<Button variant="secondary" onClick={loadTransactions}>Try again</Button>',
    ),
  );
  assert.ok(has(page, '{retryingRefresh ? "Retrying..." : "Retry"}'));
  assert.ok(
    has(
      page,
      "The change was saved successfully, but the transaction list could not be refreshed",
    ),
  );
});

test("the list comes from ONE call that loads transactions, appointments, pets and customers together", () => {
  assert.match(norm(page), /setTransactions\(await getTransactionList\(\)\)/);
  const service = read("business/services/transactionPageService.js");
  assert.match(
    norm(service),
    /Promise\.all\(\[ transactionApiService\.getTransactions\(\), appointmentApiRepository\.getAppointments\(\), petApiRepository\.getPets\(\), customerApiRepository\.getCustomers\(\), \]\)/,
  );
});

test("the Mark as Paid form ignores a second submit, handles a rejected save and does not report an ignored call", () => {
  assert.ok(has(payModal, "if (saving) return"));
  assert.ok(has(payModal, "try { result = await onSave({ paymentMethod });"));
  assert.ok(
    has(
      payModal,
      'catch { result = { ok: false, errors: { general: "Something went wrong while saving. Please try again." } };',
    ),
  );
  assert.ok(has(payModal, "if (result.ignored) return"));
});

test("the Mark as Paid form still has Discard and Confirm Payment and the 'general' error area", () => {
  const text = norm(payModal);
  assert.ok(text.includes("Discard"));
  assert.ok(text.includes("Confirm Payment"));
  assert.match(text, /errors\.general/);
  assert.match(text, /closeOnBackgroundClick=\{false\}/);
});

test("the Dashboard and Analytics services no longer use the MOCK transaction system; they use the real API sources (T7)", () => {
  // Strip comment lines, then look only at whole import statements (so the check survives Prettier wrapping).
  const importsOf = (path) =>
    read(path)
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n")
      .match(/^import[^;]*;/gm) || [];
  const dashboard = importsOf("business/services/dashboardService.js");
  const analytics = importsOf("business/services/analyticsService.js");
  const MOCK =
    /data\/repositories\/(appointment|transaction|customer|service|pet)Repository\.js|services\/(transaction|appointment|customer|service|pet)Service\.js|data\/mock/;
  for (const statements of [dashboard, analytics]) {
    for (const statement of statements)
      assert.doesNotMatch(statement, MOCK, statement);
    // the real transactions come through the T5 service, and money through the shared revenue rules
    assert.ok(statements.some((s) => s.includes("transactionApiService.js")));
    assert.ok(statements.some((s) => s.includes("utils/revenue.js")));
    assert.ok(
      statements.some((s) => s.includes("appointmentApiRepository.js")),
    );
    assert.ok(statements.some((s) => s.includes("customerApiRepository.js")));
    assert.ok(statements.some((s) => s.includes("serviceApiRepository.js")));
  }
  assert.ok(dashboard.some((s) => s.includes("petApiRepository.js")));
  // the Transactions page, its components and its page service import no mock module (8A)
  const MOCK_IMPORT =
    /from\s+["'][^"']*(data\/mock\/|idGenerator|\/(appointment|customer|pet|service|transaction)(Repository|Service)\.js)["']/;
  assert.ok(
    MOCK_IMPORT.test(
      'import x from "../../data/repositories/petRepository.js";',
    ),
  ); // the pattern recognises a mock
  assert.equal(
    MOCK_IMPORT.test(
      'import x from "../../data/repositories/petApiRepository.js";',
    ),
    false,
  );
  for (const path of [
    "presentation/pages/Transactions.jsx",
    "presentation/components/transactions/TransactionTable.jsx",
    "presentation/components/transactions/TransactionDetailsModal.jsx",
    "presentation/components/transactions/MarkPaidModal.jsx",
    "presentation/components/transactions/TransactionFilters.jsx",
    "business/services/transactionPageService.js",
    "business/services/transactionApiService.js",
  ]) {
    assert.doesNotMatch(read(path), MOCK_IMPORT, path);
  }
  // the pages still talk to their own service only, never to the transaction code directly
  for (const path of [
    "presentation/pages/Dashboard.jsx",
    "presentation/pages/Analytics.jsx",
  ]) {
    assert.doesNotMatch(
      read(path),
      /transactionPageService|transactionApiService|transactionApiRepository|transactionRepository/,
      path,
    );
  }
});

test("the T4 repository and T5 service are not imported by anything except the new page service (and the T5 service itself)", () => {
  assert.match(
    read("business/services/transactionPageService.js"),
    /from "\.\/transactionApiService\.js"/,
  );
  assert.doesNotMatch(
    read("business/services/transactionApiService.js"),
    /transactionPageService/,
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
  assert.ok(match, `${name} was not found in Transactions.jsx`);
  return match[0];
}

const FUNCTIONS = [
  "loadTransactions",
  "refreshAfterChange",
  "retryRefresh",
  "reloadQuietly",
  "askToRefund",
  "runLocked",
  "handleMarkPaid",
  "handleConfirmRefund",
];
const ADMIN = { role: "admin" };
const STAFF = { role: "staff" };
const LIST = [
  { id: 7, pet: "Mochi" },
  { id: 8, pet: "Bruno" },
]; // two rows, so a cut-off list would be noticed
const PENDING = {
  id: 7,
  status: "Pending",
  amount: 450,
  pet: "Mochi",
  customer: "Maria Santos",
};
const PAID = {
  id: 8,
  status: "Paid",
  amount: 800,
  pet: "Bruno",
  customer: "Juan Cruz",
};
const SAVE_FAILED = "Something went wrong while saving. Please try again.";

// Builds the page functions with fake state. "log" records what each setter was called with, in order.
// "actionLock" is the page's ref (an object whose .current changes at once). "timers" holds what the page schedules with
// setTimeout (the cooldown), so a test can decide when the time has passed with advance().
function buildPage(overrides = {}) {
  const log = {
    transactions: [],
    loading: [],
    loadError: [],
    notice: [],
    problem: [],
    retrying: [],
    payTarget: [],
    refundTarget: [],
    blocked: [],
    selected: [],
    order: [],
  };
  const state = {
    user: ADMIN,
    payTarget: PENDING,
    refundTarget: PAID,
    retryingRefresh: false,
    refreshProblem: null,
    ...overrides.state,
  };
  const calls = { list: 0, markPaid: [], refund: [] };
  const actionLock = { current: false };
  const timers = [];
  const scope = {
    actionLock,
    ACTION_COOLDOWN_MS: 600,
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
    },
    SAVE_FAILED_MESSAGE: SAVE_FAILED,
    canRefund,
    formatCurrency,
    getTransactionList:
      overrides.getTransactionList ??
      (async () => {
        calls.list += 1;
        log.order.push("list");
        return LIST;
      }),
    markPaid:
      overrides.markPaid ??
      (async (id, method) => {
        calls.markPaid.push([id, method]);
        return {
          ok: true,
          transaction: { id, paymentMethod: method, status: "Paid" },
        };
      }),
    refund:
      overrides.refund ??
      (async (id) => {
        calls.refund.push(id);
        return { ok: true, transaction: { id, status: "Refunded" } };
      }),
    setTransactions: (v) => log.transactions.push(v),
    setLoading: (v) => log.loading.push(v),
    setLoadError: (v) => log.loadError.push(v),
    setNotice: (v) => {
      log.notice.push(v);
      log.order.push("notice");
    },
    setRefreshProblem: (v) =>
      log.problem.push(typeof v === "function" ? v(state.refreshProblem) : v),
    setPayTarget: (v) => {
      log.payTarget.push(v);
      log.order.push(`pay:${v}`);
    },
    setRefundTarget: (v) => log.refundTarget.push(v),
    setBlockedMessage: (v) => log.blocked.push(v),
    setSelectedId: (v) => log.selected.push(v),
  };
  const body = `
    const user = state.user;
    let retryingRefresh = state.retryingRefresh, refreshProblem = state.refreshProblem;
    let payTarget = state.payTarget, refundTarget = state.refundTarget;
    const setRetryingRefresh = (v) => { retryingRefresh = v; log.retrying.push(v); };
    ${FUNCTIONS.map(functionSource).join("\n")}
    return { ${FUNCTIONS.join(", ")} };
  `;
  const names = [...Object.keys(scope), "state", "log"];
  const fns = new Function(...names, body)(...Object.values(scope), state, log);
  const advance = () => timers.splice(0).forEach((timer) => timer.fn()); // "the cooldown time has passed"
  return { log, calls, fns, state, actionLock, timers, advance };
}

const apiError = (message, status) =>
  Object.assign(new Error(message), { name: "ApiError", status });

// ---- load -----------------------------------------------------------------------------------------------------

test("load: the list is read and stored; loading ends", async () => {
  const { log, fns } = buildPage();
  await fns.loadTransactions();
  assert.deepEqual(log.transactions, [LIST]);
  assert.deepEqual(log.loading, [true, false]);
  assert.deepEqual(log.loadError, [""]);
});

test("load: if the list fails (any of the four requests), the page shows the server's message and stores nothing", async () => {
  const error = apiError(
    "Cannot reach the server. Please check that the PetCare backend is running.",
    0,
  );
  const { log, fns } = buildPage({
    getTransactionList: async () => {
      throw error;
    },
  });
  await fns.loadTransactions();
  assert.deepEqual(log.loadError, ["", error.message]);
  assert.deepEqual(log.transactions, []);
  assert.deepEqual(log.loading, [true, false]);
});

test("load: an unexpected (non-API) error becomes the generic message", async () => {
  const { log, fns } = buildPage({
    getTransactionList: async () => {
      throw new TypeError("x is undefined");
    },
  });
  await fns.loadTransactions();
  assert.equal(
    log.loadError.at(-1),
    "Could not load transactions. Please try again.",
  );
});

test("load: Try again clears the old error first and loads again", async () => {
  const { log, calls, fns } = buildPage();
  await fns.loadTransactions();
  await fns.loadTransactions();
  assert.equal(calls.list, 2);
  assert.deepEqual(log.loadError, ["", ""]);
  assert.deepEqual(log.loading, [true, false, true, false]);
});

// ---- refresh and Retry -------------------------------------------------------------------------------------------

test("saved OK but the list refresh FAILS: no error notice, the amber Retry banner appears", async () => {
  const { log, fns } = buildPage({
    getTransactionList: async () => {
      throw apiError("down", 0);
    },
  });
  await fns.refreshAfterChange("Transaction 7 was refunded (₱450.00).");
  assert.deepEqual(log.notice, [null]);
  assert.deepEqual(log.problem, [
    { savedText: "Transaction 7 was refunded (₱450.00).", retryFailed: false },
  ]);
  assert.deepEqual(log.transactions, []);
});

test("Retry succeeds: the list is updated, the notice names the saved change, the warning goes away", async () => {
  const { log, fns } = buildPage({
    state: {
      refreshProblem: {
        savedText: "Transaction 7 was refunded.",
        retryFailed: false,
      },
    },
  });
  await fns.retryRefresh();
  assert.deepEqual(log.transactions, [LIST]);
  assert.deepEqual(log.notice, [
    {
      type: "success",
      text: "Transaction 7 was refunded. The transaction list is now up to date.",
    },
  ]);
  assert.deepEqual(log.problem, [null]);
  assert.deepEqual(log.retrying, [true, false]);
});

test("Retry fails again: the warning stays with retryFailed, and Retry works again afterwards", async () => {
  const { log, fns } = buildPage({
    getTransactionList: async () => {
      throw apiError("down", 0);
    },
    state: { refreshProblem: { savedText: "Saved.", retryFailed: false } },
  });
  await fns.retryRefresh();
  assert.deepEqual(log.problem, [{ savedText: "Saved.", retryFailed: true }]);
  assert.deepEqual(log.retrying, [true, false]);
  assert.deepEqual(log.notice, []);
});

test("a second Retry click while a retry is running does nothing", async () => {
  const { log, calls, fns } = buildPage({
    state: {
      retryingRefresh: true,
      refreshProblem: { savedText: "Saved.", retryFailed: false },
    },
  });
  await fns.retryRefresh();
  assert.equal(calls.list, 0);
  assert.deepEqual(log.retrying, []);
});

test("reloadQuietly: updates the list, and if the reload fails nothing else changes", async () => {
  const good = buildPage();
  await good.fns.reloadQuietly();
  assert.deepEqual(good.log.transactions, [LIST]);
  assert.deepEqual(good.log.problem, [null]);
  const bad = buildPage({
    getTransactionList: async () => {
      throw apiError("down", 0);
    },
  });
  await bad.fns.reloadQuietly();
  assert.deepEqual(bad.log.transactions, []);
  assert.deepEqual(bad.log.problem, []);
  assert.deepEqual(bad.log.notice, []);
});

// ---- Mark as Paid ------------------------------------------------------------------------------------------------

test("mark paid: the id and the chosen method go to the service, the list is reloaded, a success notice names the method, then the form closes", async () => {
  const { log, calls, fns, advance } = buildPage();
  const result = await fns.handleMarkPaid({ paymentMethod: "GCash" });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.markPaid, [[7, "GCash"]]);
  assert.deepEqual(log.transactions, [LIST]);
  assert.deepEqual(log.notice, [
    { type: "success", text: "Transaction 7 was marked as paid (GCash)." },
  ]);
  assert.deepEqual(log.payTarget, [null]);
  assert.deepEqual(log.order, ["list", "notice", "pay:null"]); // the list is reloaded BEFORE the form closes
  advance();
});

test("mark paid: saved OK but the reload fails: the form closes and the Retry banner appears (not an error)", async () => {
  const { log, fns, advance } = buildPage({
    getTransactionList: async () => {
      throw apiError("down", 0);
    },
  });
  const result = await fns.handleMarkPaid({ paymentMethod: "Cash" });
  assert.equal(result.ok, true);
  assert.deepEqual(log.payTarget, [null]);
  assert.deepEqual(log.problem, [
    {
      savedText: "Transaction 7 was marked as paid (Cash).",
      retryFailed: false,
    },
  ]);
  assert.ok(!log.notice.some((n) => n && n.type === "error"));
  advance();
});

test("mark paid: a 404 or 409 (stale page) closes the form, shows the server's exact message in the banner and reloads the list", async () => {
  for (const message of [
    "A Paid transaction cannot be marked as paid.",
    "Transaction 7 was not found.",
  ]) {
    const { log, calls, fns, advance } = buildPage({
      markPaid: async () => ({
        ok: false,
        errors: { general: message },
        stale: true,
      }),
    });
    const result = await fns.handleMarkPaid({ paymentMethod: "Cash" });
    assert.equal(result.ok, false);
    assert.deepEqual(log.payTarget, [null]);
    assert.deepEqual(log.notice, [{ type: "error", text: message }]);
    assert.equal(calls.list, 1);
    assert.deepEqual(log.transactions, [LIST]);
    advance();
  }
});

test("mark paid: a stale answer AND a failing reload still closes the form and keeps the server's message", async () => {
  const { log, fns, advance } = buildPage({
    markPaid: async () => ({
      ok: false,
      errors: { general: "A Paid transaction cannot be marked as paid." },
      stale: true,
    }),
    getTransactionList: async () => {
      throw apiError("down", 0);
    },
  });
  await fns.handleMarkPaid({ paymentMethod: "Cash" });
  assert.deepEqual(log.payTarget, [null]);
  assert.deepEqual(log.notice, [
    { type: "error", text: "A Paid transaction cannot be marked as paid." },
  ]);
  advance();
});

test("mark paid: any other refusal (400, 403, 500, server down) goes back to the form; the form stays open and the list is not reloaded", async () => {
  const refusals = [
    {
      ok: false,
      errors: { paymentMethod: "Payment method is required." },
      stale: false,
    },
    {
      ok: false,
      errors: { general: "You do not have permission to do this." },
      stale: false,
    },
    {
      ok: false,
      errors: { general: "Something went wrong on the server." },
      stale: false,
    },
  ];
  for (const refusal of refusals) {
    const { log, calls, fns, advance } = buildPage({
      markPaid: async () => refusal,
    });
    const result = await fns.handleMarkPaid({ paymentMethod: "" });
    assert.deepEqual(result, refusal);
    assert.deepEqual(log.payTarget, []);
    assert.deepEqual(log.notice, []);
    assert.equal(calls.list, 0);
    advance();
  }
});

test("mark paid: an unexpected error becomes the generic message inside the form (no crash) and the guard is released", async () => {
  const { log, fns, actionLock, advance } = buildPage({
    markPaid: async () => {
      throw new RangeError("boom");
    },
  });
  const result = await fns.handleMarkPaid({ paymentMethod: "Cash" });
  assert.deepEqual(result, { ok: false, errors: { general: SAVE_FAILED } });
  assert.deepEqual(log.payTarget, []);
  assert.equal(actionLock.current, true); // still locked until the cooldown ...
  advance();
  assert.equal(actionLock.current, false); // ... and then free (never stuck)
});

// ---- Refund ------------------------------------------------------------------------------------------------------

test("refund step 1: an admin may start a refund for a Paid transaction (the confirm dialog opens, details close)", () => {
  const { log, fns } = buildPage({ state: { user: ADMIN } });
  fns.askToRefund(PAID);
  assert.deepEqual(log.selected, [null]);
  assert.deepEqual(log.refundTarget, [PAID]);
});

test("refund step 1: STAFF can never start a refund, even for a Paid transaction (a second lock behind the hidden button)", () => {
  for (const user of [
    STAFF,
    { role: "customer" },
    { role: "owner" },
    {},
    undefined,
  ]) {
    const { log, fns } = buildPage({ state: { user: user ?? {} } });
    fns.askToRefund(PAID);
    assert.deepEqual(log.refundTarget, [], JSON.stringify(user));
  }
});

test("refund step 1: a Pending or Refunded transaction cannot be refunded, not even by an admin", () => {
  for (const status of ["Pending", "Refunded"]) {
    const { log, fns } = buildPage({ state: { user: ADMIN } });
    fns.askToRefund({ ...PAID, status });
    assert.deepEqual(log.refundTarget, [], status);
  }
});

test("refund step 2: the id goes to the service, the dialog closes, the list is reloaded and the notice shows the amount", async () => {
  const { log, calls, fns, advance } = buildPage();
  await fns.handleConfirmRefund();
  assert.deepEqual(calls.refund, [8]);
  assert.deepEqual(log.refundTarget, [null]);
  assert.deepEqual(log.transactions, [LIST]);
  assert.deepEqual(log.notice, [
    {
      type: "success",
      text: `Transaction 8 was refunded (${formatCurrency(800)}).`,
    },
  ]);
  assert.deepEqual(log.blocked, []);
  advance();
});

test("refund step 2: STAFF who somehow reach the confirm step send NO request", async () => {
  const { log, calls, fns, advance } = buildPage({ state: { user: STAFF } });
  await fns.handleConfirmRefund();
  assert.deepEqual(calls.refund, []);
  assert.deepEqual(log.blocked, []);
  advance();
});

test("refund: a 409 or 404 shows the server's exact message in the 'Cannot refund' window AND reloads the list", async () => {
  for (const message of [
    "This transaction was already refunded.",
    "A Pending transaction cannot be refunded. Nothing has been paid yet.",
    "Transaction 8 was not found.",
  ]) {
    const { log, calls, fns, advance } = buildPage({
      refund: async () => ({ ok: false, error: message, stale: true }),
    });
    await fns.handleConfirmRefund();
    assert.deepEqual(log.blocked, [{ title: "Cannot refund", text: message }]);
    assert.equal(calls.list, 1);
    assert.deepEqual(log.notice, []);
    advance();
  }
});

test("refund: a 403 or 500 shows the server's message and does NOT reload the list", async () => {
  for (const message of [
    "You do not have permission to do this.",
    "Something went wrong on the server.",
  ]) {
    const { log, calls, fns, advance } = buildPage({
      refund: async () => ({ ok: false, error: message, stale: false }),
    });
    await fns.handleConfirmRefund();
    assert.deepEqual(log.blocked, [{ title: "Cannot refund", text: message }]);
    assert.equal(calls.list, 0);
    advance();
  }
});

test("refund: saved OK but the reload fails: the Retry banner appears, not an error", async () => {
  const { log, fns, advance } = buildPage({
    getTransactionList: async () => {
      throw apiError("down", 0);
    },
  });
  await fns.handleConfirmRefund();
  assert.deepEqual(log.problem, [
    {
      savedText: `Transaction 8 was refunded (${formatCurrency(800)}).`,
      retryFailed: false,
    },
  ]);
  assert.deepEqual(log.blocked, []);
  advance();
});

test("refund: an unexpected error becomes the generic message and the guard is released", async () => {
  const { log, fns, actionLock, advance } = buildPage({
    refund: async () => {
      throw new RangeError("boom");
    },
  });
  await fns.handleConfirmRefund();
  assert.deepEqual(log.blocked, [
    { title: "Cannot refund", text: SAVE_FAILED },
  ]);
  advance();
  assert.equal(actionLock.current, false);
});

// ---- DOUBLE CLICK protection -------------------------------------------------------------------------------------

function assertLockCycle({ actionLock, advance, timers }) {
  assert.equal(actionLock.current, true, "the lock is kept for the cooldown");
  advance();
  assert.equal(actionLock.current, false, "and released after it");
}

test("DOUBLE CLICK: a second 'Confirm Payment' while the first is being sent sends only ONE request", async () => {
  let release;
  const sent = [];
  const { calls, fns, actionLock, advance } = buildPage({
    markPaid: (id, method) => {
      sent.push([id, method]);
      if (sent.length > 1)
        return Promise.resolve({
          ok: true,
          transaction: { id, paymentMethod: method },
        });
      return new Promise((resolve) => {
        release = () =>
          resolve({ ok: true, transaction: { id, paymentMethod: method } });
      });
    },
  });
  const first = fns.handleMarkPaid({ paymentMethod: "Cash" });
  const second = await fns.handleMarkPaid({ paymentMethod: "Cash" });
  assert.deepEqual(second, { ok: false, ignored: true });
  assert.equal(sent.length, 1);
  release();
  await first;
  assertLockCycle({ actionLock, advance });
  assert.equal(calls.list, 1);
});

test("DOUBLE CLICK: a refund click while a payment is being sent (or has only just finished) is ignored, and the dialog stays", async () => {
  let release;
  const { log, calls, fns, actionLock, advance } = buildPage({
    markPaid: () =>
      new Promise((resolve) => {
        release = () =>
          resolve({ ok: true, transaction: { id: 7, paymentMethod: "Cash" } });
      }),
  });
  const pending = fns.handleMarkPaid({ paymentMethod: "Cash" });
  await fns.handleConfirmRefund();
  assert.deepEqual(calls.refund, []);
  assert.deepEqual(log.refundTarget, []); // the confirm dialog was NOT closed
  release();
  await pending;
  await fns.handleConfirmRefund(); // finished, but still inside the cooldown
  assert.deepEqual(calls.refund, []);
  assert.deepEqual(log.refundTarget, []);
  advance();
  assert.equal(actionLock.current, false);
});

test("REGRESSION: Mark as Paid then a quick click on the Refund spot never refunds the payment that was just made", async () => {
  const { calls, fns, advance } = buildPage();
  await fns.handleMarkPaid({ paymentMethod: "Cash" }); // finishes completely, the list is reloaded
  await fns.handleConfirmRefund(); // the second click lands a moment later
  assert.equal(calls.markPaid.length, 1);
  assert.equal(calls.refund.length, 0);
  advance();
});

test("REGRESSION: two clicks in the SAME instant (before the page could re-render) send only one request", async () => {
  const { calls, fns, advance } = buildPage();
  await Promise.all([
    fns.handleMarkPaid({ paymentMethod: "Cash" }),
    fns.handleMarkPaid({ paymentMethod: "Cash" }),
    fns.handleMarkPaid({ paymentMethod: "Cash" }),
  ]);
  assert.equal(calls.markPaid.length, 1);
  advance();
});

test("normal use still works: after the cooldown the next action goes through", async () => {
  const { calls, fns, advance } = buildPage();
  await fns.handleMarkPaid({ paymentMethod: "Cash" });
  advance();
  await fns.handleConfirmRefund();
  assert.equal(calls.markPaid.length, 1);
  assert.equal(calls.refund.length, 1);
  advance();
});

test("the cooldown is also applied after a REFUSED change (the lock is never stuck, and never released early)", async () => {
  const { fns, actionLock, advance, timers } = buildPage({
    markPaid: async () => ({
      ok: false,
      errors: { general: "Something went wrong on the server." },
      stale: false,
    }),
  });
  await fns.handleMarkPaid({ paymentMethod: "Cash" });
  assert.equal(timers.length, 1);
  assertLockCycle({ actionLock, advance });
});

test("the lock is a ref that is taken BEFORE the first await, not a state value", () => {
  const source = flat(functionSource("runLocked"));
  assert.match(
    source,
    /if \(actionLock\.current\) return \{ ok: false, ignored: true \}; actionLock\.current = true; try \{ return await send\(\);/,
  );
  assert.match(flat(page), /const actionLock = useRef\(false\)/);
  assert.match(
    flat(functionSource("handleConfirmRefund")),
    /if \(actionLock\.current\) return/,
  );
});

test("the cooldown is released by a timer of a sensible length (long enough for a double click, short enough not to be noticed)", () => {
  const match = page.match(/const ACTION_COOLDOWN_MS = (\d+);/);
  assert.ok(match);
  const ms = Number(match[1]);
  assert.ok(ms >= 400 && ms <= 1000, `cooldown is ${ms} ms`);
  assert.match(
    flat(functionSource("runLocked")),
    /finally \{ setTimeout\(\(\) => \{ actionLock\.current = false; \}, ACTION_COOLDOWN_MS\); \}/,
  );
});
