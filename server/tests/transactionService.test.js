// Tests for the transaction business rules (createTransactionService), and for its wiring (transactionService).
//
// What is real here:  the business service, the real validator and the real UPDATE_OUTCOME values.
// What is fake here:  the repository. A small in-memory table stands in for MySQL. It obeys the same status conditions
//                     as the real SQL ("only if still Pending", "only if still Paid") and answers with the same outcomes.
// So this proves the RULES, the order of the steps and how outcomes become results. It does NOT use real MySQL, so it
// cannot prove the SQL, the enum, the CHECK rule or CURDATE() work. That needs the real-database checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTransactionService } from "../src/business/services/createTransactionService.js";
import { UPDATE_OUTCOME } from "../src/data/repositories/transactionRepository.js";

const ADMIN = { role: "admin", customerId: null };
const STAFF = { role: "staff", customerId: null };
const CUSTOMER = { role: "customer", customerId: 30 };
const NO_PROFILE = { role: "customer", customerId: null };

const PENDING = {
  id: 7,
  appointmentId: 19,
  serviceName: "Flea & Tick Care",
  amount: 450,
  paymentMethod: "",
  status: "Pending",
  date: "2026-11-30",
  paidDate: "",
};
const PAID = {
  ...PENDING,
  status: "Paid",
  paymentMethod: "GCash",
  paidDate: "2026-11-30",
};
const REFUNDED = { ...PAID, status: "Refunded" };

// A fake repository around an in-memory table. "calls" records every call, in order.
function createFake(rows = [PENDING]) {
  const table = new Map(rows.map((row) => [row.id, { ...row }]));
  const calls = [];
  const hooks = { error: null };
  const throwIfFailing = () => {
    if (hooks.error) throw hooks.error;
  };
  const repository = {
    getTransactions: async (...args) => {
      calls.push(["getTransactions", ...args]);
      throwIfFailing();
      return [...table.values()].map((row) => ({ ...row }));
    },
    getTransactionById: async (...args) => {
      calls.push(["getTransactionById", ...args]);
      throwIfFailing();
      const row = table.get(args[0]);
      return row ? { ...row } : null;
    },
    markTransactionPaid: async (...args) => {
      calls.push(["markTransactionPaid", ...args]);
      throwIfFailing();
      const [id, method] = args;
      const row = table.get(id);
      if (!row) return { outcome: UPDATE_OUTCOME.NOT_FOUND, transaction: null };
      if (row.status !== "Pending")
        return {
          outcome: UPDATE_OUTCOME.WRONG_STATUS,
          transaction: { ...row },
        };
      Object.assign(row, {
        status: "Paid",
        paymentMethod: method,
        paidDate: "2026-11-30",
      });
      return { outcome: UPDATE_OUTCOME.UPDATED, transaction: { ...row } };
    },
    refundTransaction: async (...args) => {
      calls.push(["refundTransaction", ...args]);
      throwIfFailing();
      const [id] = args;
      const row = table.get(id);
      if (!row) return { outcome: UPDATE_OUTCOME.NOT_FOUND, transaction: null };
      if (row.status !== "Paid")
        return {
          outcome: UPDATE_OUTCOME.WRONG_STATUS,
          transaction: { ...row },
        };
      row.status = "Refunded";
      return { outcome: UPDATE_OUTCOME.UPDATED, transaction: { ...row } };
    },
  };
  return {
    repository,
    table,
    calls,
    hooks,
    service: createTransactionService({ transactions: repository }),
  };
}

const FORBIDDEN = {
  ok: false,
  type: "forbidden",
  message: "You do not have permission to do this.",
};

// ---------------------------------------------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------------------------------------------

test("admin and staff may list and view; customers are forbidden", async () => {
  for (const actor of [ADMIN, STAFF]) {
    const { service } = createFake();
    assert.equal((await service.getTransactionList(actor)).ok, true);
    assert.equal((await service.getTransaction(7, actor)).ok, true);
  }
  for (const actor of [CUSTOMER, NO_PROFILE]) {
    const { service, calls } = createFake();
    assert.deepEqual(await service.getTransactionList(actor), FORBIDDEN);
    assert.deepEqual(await service.getTransaction(7, actor), FORBIDDEN);
    assert.equal(calls.length, 0);
  }
});

test("admin and staff may mark a payment as paid; customers are forbidden", async () => {
  for (const actor of [ADMIN, STAFF]) {
    const { service } = createFake();
    assert.equal(
      (await service.markTransactionPaid(7, { paymentMethod: "Cash" }, actor))
        .ok,
      true,
    );
  }
  for (const actor of [CUSTOMER, NO_PROFILE]) {
    const { service, calls } = createFake();
    assert.deepEqual(
      await service.markTransactionPaid(7, { paymentMethod: "Cash" }, actor),
      FORBIDDEN,
    );
    assert.equal(calls.length, 0);
  }
});

test("REFUND is admin only: staff and customers are forbidden", async () => {
  const admin = createFake([PAID]);
  assert.equal((await admin.service.refundTransaction(7, ADMIN)).ok, true);

  for (const actor of [STAFF, CUSTOMER, NO_PROFILE]) {
    const { service, calls, table } = createFake([PAID]);
    assert.deepEqual(
      await service.refundTransaction(7, actor),
      FORBIDDEN,
      actor.role,
    );
    assert.equal(calls.length, 0);
    assert.equal(table.get(7).status, "Paid"); // nothing changed
  }
});

test("a forbidden actor is turned away FIRST: a bad id or a bad body makes no difference, and the repository is never called", async () => {
  for (const actor of [CUSTOMER, NO_PROFILE]) {
    const { service, calls } = createFake();
    assert.deepEqual(await service.getTransaction("abc", actor), FORBIDDEN);
    assert.deepEqual(
      await service.markTransactionPaid("abc", {}, actor),
      FORBIDDEN,
    );
    assert.deepEqual(
      await service.markTransactionPaid("abc", null, actor),
      FORBIDDEN,
    );
    assert.deepEqual(await service.refundTransaction("abc", actor), FORBIDDEN);
    assert.equal(calls.length, 0);
  }
  const staff = createFake();
  assert.deepEqual(
    await staff.service.refundTransaction("abc", STAFF),
    FORBIDDEN,
  ); // staff + bad id: still forbidden, not 400
  assert.equal(staff.calls.length, 0);
});

test("a missing actor or an unknown role is a programming mistake: it throws, and nothing is read or changed", async () => {
  for (const actor of [
    undefined,
    null,
    {},
    { role: "owner" },
    { role: "Admin" },
    { role: "" },
    "admin",
    5,
  ]) {
    const { service, calls } = createFake();
    await assert.rejects(
      () => service.getTransactionList(actor),
      /needs an actor with a role/,
      JSON.stringify(actor),
    );
    await assert.rejects(
      () => service.getTransaction(7, actor),
      /needs an actor/,
    );
    await assert.rejects(
      () => service.markTransactionPaid(7, { paymentMethod: "Cash" }, actor),
      /needs an actor/,
    );
    await assert.rejects(
      () => service.refundTransaction(7, actor),
      /needs an actor/,
    );
    assert.equal(calls.length, 0);
  }
});

test("the actor comes from the caller only: a role or customer id inside the body changes nothing", async () => {
  const { service, calls } = createFake();
  const result = await service.markTransactionPaid(
    7,
    { paymentMethod: "Cash", role: "admin", customerId: 1 },
    CUSTOMER,
  );
  assert.deepEqual(result, FORBIDDEN);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------------------

test("the list returns { ok, transactions } exactly as the repository gave them, with no filters passed on", async () => {
  const { service, calls } = createFake(
    [REFUNDED, PAID, PENDING].map((row, i) => ({ ...row, id: 9 - i })),
  );
  const result = await service.getTransactionList(STAFF);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.transactions.map((t) => t.id),
    [9, 8, 7],
  ); // the order of the repository is kept
  assert.deepEqual(calls, [["getTransactions"]]); // called with no arguments: no filters
});

test("an empty table is an empty list, not an error", async () => {
  const { service } = createFake([]);
  assert.deepEqual(await service.getTransactionList(ADMIN), {
    ok: true,
    transactions: [],
  });
});

test("view one: the transaction is returned; an id as text is turned into a number", async () => {
  const { service, calls } = createFake([PAID]);
  assert.deepEqual(await service.getTransaction("7", STAFF), {
    ok: true,
    transaction: PAID,
  });
  assert.deepEqual(calls, [["getTransactionById", 7]]);
});

test("view one: a missing transaction is 404 and a bad id is 400 (and never reaches the repository)", async () => {
  const { service, calls } = createFake();
  assert.deepEqual(await service.getTransaction(99, ADMIN), {
    ok: false,
    type: "notFound",
    message: "Transaction 99 was not found.",
  });
  for (const id of [
    "abc",
    "0",
    "-1",
    "1.5",
    "",
    null,
    undefined,
    "4294967296",
    "7 OR 1=1",
  ]) {
    const result = await service.getTransaction(id, ADMIN);
    assert.equal(result.ok, false, String(id));
    assert.equal(result.type, "validation");
    assert.deepEqual(result.errors, {
      id: "The transaction id must be a positive whole number.",
    });
  }
  assert.equal(
    calls.filter(([name]) => name === "getTransactionById").length,
    1,
  ); // only the 99 lookup
});

// ---------------------------------------------------------------------------------------------------------------
// Mark as paid
// ---------------------------------------------------------------------------------------------------------------

test("mark paid: each payment method goes to the repository with a NUMBER id, and the paid transaction is returned", async () => {
  for (const method of ["Cash", "GCash", "Card"]) {
    const { service, calls } = createFake();
    const result = await service.markTransactionPaid(
      "7",
      { paymentMethod: method },
      STAFF,
    );
    assert.equal(result.ok, true);
    assert.equal(result.transaction.status, "Paid");
    assert.equal(result.transaction.paymentMethod, method);
    assert.equal(result.transaction.paidDate, "2026-11-30");
    assert.deepEqual(calls, [["markTransactionPaid", 7, method]]);
  }
});

test("mark paid: the service passes exactly the id and the method, never a date, an amount or a status", async () => {
  const { service, calls } = createFake();
  await service.markTransactionPaid(
    7,
    {
      paymentMethod: "Card",
      amount: 1,
      status: "Refunded",
      paidDate: "2000-01-01",
      date: "2000-01-01",
      id: 9,
    },
    ADMIN,
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ["markTransactionPaid", 7, "Card"]);
  assert.equal(calls[0].length, 3);
});

test("mark paid: a bad id is 400 and the repository is not called", async () => {
  const { service, calls } = createFake();
  for (const id of [
    "abc",
    "0",
    "-5",
    "1.5",
    "",
    null,
    undefined,
    "4294967296",
  ]) {
    const result = await service.markTransactionPaid(
      id,
      { paymentMethod: "Cash" },
      ADMIN,
    );
    assert.equal(result.type, "validation", String(id));
    assert.deepEqual(result.errors, {
      id: "The transaction id must be a positive whole number.",
    });
  }
  assert.equal(calls.length, 0);
});

test("mark paid: a bad body is 400 with the field error, and the repository is not called", async () => {
  const { service, calls, table } = createFake();
  for (const body of [
    undefined,
    null,
    {},
    { paymentMethod: "" },
    { paymentMethod: "Cheque" },
    { paymentMethod: "cash" },
    { paymentMethod: 5 },
    { paymentMethod: ["Cash"] },
    "Cash",
    [],
  ]) {
    const result = await service.markTransactionPaid(7, body, STAFF);
    assert.equal(result.ok, false, JSON.stringify(body));
    assert.equal(result.type, "validation");
    assert.equal(result.message, "Validation failed. Please check the fields.");
    assert.ok(result.errors.paymentMethod);
  }
  assert.equal(calls.length, 0);
  assert.equal(table.get(7).status, "Pending");
});

test("mark paid: the ID is checked before the body (a bad id with a bad body reports the id)", async () => {
  const { service } = createFake();
  const result = await service.markTransactionPaid("abc", {}, ADMIN);
  assert.deepEqual(Object.keys(result.errors), ["id"]);
});

test("mark paid: a transaction that does not exist is 404", async () => {
  const { service } = createFake();
  assert.deepEqual(
    await service.markTransactionPaid(404, { paymentMethod: "Cash" }, ADMIN),
    { ok: false, type: "notFound", message: "Transaction 404 was not found." },
  );
});

test("mark paid: only Pending can be paid; Paid and Refunded are 409 with the approved messages, and nothing changes", async () => {
  const paid = createFake([PAID]);
  assert.deepEqual(
    await paid.service.markTransactionPaid(7, { paymentMethod: "Cash" }, ADMIN),
    {
      ok: false,
      type: "conflict",
      message: "A Paid transaction cannot be marked as paid.",
    },
  );
  assert.equal(paid.table.get(7).paymentMethod, "GCash"); // the old method was not overwritten

  const refunded = createFake([REFUNDED]);
  assert.deepEqual(
    await refunded.service.markTransactionPaid(
      7,
      { paymentMethod: "Cash" },
      STAFF,
    ),
    {
      ok: false,
      type: "conflict",
      message: "A Refunded transaction cannot be marked as paid.",
    },
  );
  assert.equal(refunded.table.get(7).status, "Refunded");
});

test("mark paid: two requests for the same Pending transaction (a double click, or two staff members): only the first succeeds", async () => {
  const { service, table } = createFake();
  const [first, second] = await Promise.all([
    service.markTransactionPaid(7, { paymentMethod: "Cash" }, STAFF),
    service.markTransactionPaid(7, { paymentMethod: "Card" }, ADMIN),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(second.type, "conflict");
  assert.equal(second.message, "A Paid transaction cannot be marked as paid.");
  assert.equal(table.get(7).paymentMethod, "Cash");
});

// ---------------------------------------------------------------------------------------------------------------
// Refund
// ---------------------------------------------------------------------------------------------------------------

test("refund: a Paid transaction becomes Refunded and keeps its payment method and paid date", async () => {
  const { service, calls } = createFake([PAID]);
  const result = await service.refundTransaction("7", ADMIN);
  assert.equal(result.ok, true);
  assert.deepEqual(result.transaction, REFUNDED);
  assert.deepEqual(calls, [["refundTransaction", 7]]); // only the number id is passed
});

test("refund: a bad id is 400 and the repository is not called", async () => {
  const { service, calls } = createFake([PAID]);
  for (const id of ["abc", "0", "-5", "1.5", "", null, undefined]) {
    const result = await service.refundTransaction(id, ADMIN);
    assert.equal(result.type, "validation", String(id));
  }
  assert.equal(calls.length, 0);
});

test("refund: a transaction that does not exist is 404", async () => {
  const { service } = createFake([PAID]);
  assert.deepEqual(await service.refundTransaction(404, ADMIN), {
    ok: false,
    type: "notFound",
    message: "Transaction 404 was not found.",
  });
});

test("refund: Pending and already Refunded are 409 with the approved messages, and nothing changes", async () => {
  const pending = createFake([PENDING]);
  assert.deepEqual(await pending.service.refundTransaction(7, ADMIN), {
    ok: false,
    type: "conflict",
    message:
      "A Pending transaction cannot be refunded. Nothing has been paid yet.",
  });
  assert.equal(pending.table.get(7).status, "Pending");

  const refunded = createFake([REFUNDED]);
  assert.deepEqual(await refunded.service.refundTransaction(7, ADMIN), {
    ok: false,
    type: "conflict",
    message: "This transaction was already refunded.",
  });
});

test("refund: two requests for the same Paid transaction: only the first succeeds", async () => {
  const { service } = createFake([PAID]);
  const [first, second] = await Promise.all([
    service.refundTransaction(7, ADMIN),
    service.refundTransaction(7, ADMIN),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.type, "conflict");
  assert.equal(second.message, "This transaction was already refunded.");
});

// ---------------------------------------------------------------------------------------------------------------
// The whole life of a payment
// ---------------------------------------------------------------------------------------------------------------

test("Pending -> Paid -> Refunded works, and every other move is refused", async () => {
  const { service, table } = createFake();
  assert.equal((await service.refundTransaction(7, ADMIN)).type, "conflict"); // Pending cannot be refunded
  assert.equal(
    (await service.markTransactionPaid(7, { paymentMethod: "GCash" }, STAFF))
      .ok,
    true,
  );
  assert.equal(
    (await service.markTransactionPaid(7, { paymentMethod: "Cash" }, STAFF))
      .type,
    "conflict",
  ); // Paid cannot be paid again
  assert.equal((await service.refundTransaction(7, STAFF)).type, "forbidden"); // staff cannot refund
  assert.equal((await service.refundTransaction(7, ADMIN)).ok, true);
  assert.equal(
    (await service.markTransactionPaid(7, { paymentMethod: "Cash" }, ADMIN))
      .type,
    "conflict",
  ); // Refunded is final
  assert.equal((await service.refundTransaction(7, ADMIN)).type, "conflict");
  assert.deepEqual(table.get(7), REFUNDED);
});

// ---------------------------------------------------------------------------------------------------------------
// Errors from the repository are not swallowed
// ---------------------------------------------------------------------------------------------------------------

test("a database error is thrown to the caller, never turned into a result", async () => {
  const failures = [
    new Error("connection lost"),
    Object.assign(new Error("Check constraint violated"), {
      code: "ER_CHECK_CONSTRAINT_VIOLATED",
    }),
    Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY" }),
    Object.assign(new Error("Data truncated"), { code: "WARN_DATA_TRUNCATED" }),
  ];
  for (const failure of failures) {
    const { service, hooks } = createFake(
      [PAID, PENDING].map((row, i) => ({ ...row, id: 7 + i })),
    );
    hooks.error = failure;
    await assert.rejects(
      () => service.getTransactionList(ADMIN),
      (error) => error === failure,
    );
    await assert.rejects(
      () => service.getTransaction(7, ADMIN),
      (error) => error === failure,
    );
    await assert.rejects(
      () => service.markTransactionPaid(8, { paymentMethod: "Cash" }, ADMIN),
      (error) => error === failure,
    );
    await assert.rejects(
      () => service.refundTransaction(7, ADMIN),
      (error) => error === failure,
    );
  }
});

test("an update outcome the service does not know is an error, not a success", async () => {
  const service = createTransactionService({
    transactions: {
      markTransactionPaid: async () => ({
        outcome: "something_else",
        transaction: null,
      }),
      refundTransaction: async () => ({ outcome: undefined }),
    },
  });
  await assert.rejects(
    () => service.markTransactionPaid(7, { paymentMethod: "Cash" }, ADMIN),
    /Unknown update outcome/,
  );
  await assert.rejects(
    () => service.refundTransaction(7, ADMIN),
    /Unknown update outcome/,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Scope and wiring
// ---------------------------------------------------------------------------------------------------------------

const read = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
const code = (text) => text.replace(/\/\/.*$/gm, ""); // without comments
// Formatting-proof: no comments, no whitespace, no trailing commas, one quote style, and "(id) =>" the same as "id =>".
const tight = (text) =>
  code(text)
    .replace(/\s+/g, "")
    .replace(/,(?=[)}\]])/g, "")
    .replace(/'/g, '"')
    .replace(/\((\w+)\)=>/g, "$1=>");

test("the service exports exactly the four functions: no create, update-amount or delete", () => {
  const { service } = createFake();
  assert.deepEqual(Object.keys(service).sort(), [
    "getTransaction",
    "getTransactionList",
    "markTransactionPaid",
    "refundTransaction",
  ]);
});

test("the logic file knows nothing about Express, MySQL or the pool, and sets no date itself", () => {
  const source = code(read("business/services/createTransactionService.js"));
  assert.equal(
    /express|mysql|pool|req\b|res\b/i.test(
      source.replace(/\bresult|response/g, ""),
    ),
    false,
  );
  assert.equal(/new Date|Date\.now|toISOString|CURDATE/.test(source), false);
  assert.match(
    source,
    /import \{ UPDATE_OUTCOME \} from "\.\.\/\.\.\/data\/repositories\/transactionRepository\.js";/,
  );
});

test("the wiring binds the real pool to all four repository calls and re-exports the four service functions", () => {
  const wiring = tight(read("business/services/transactionService.js"));
  assert.ok(wiring.includes('import{pool}from"../../data/database/pool.js"'));
  assert.ok(
    wiring.includes(
      "getTransactions:()=>transactionRepository.getTransactions(pool)",
    ),
  );
  assert.ok(
    wiring.includes(
      "getTransactionById:id=>transactionRepository.getTransactionById(pool,id)",
    ),
  );
  assert.ok(
    wiring.includes(
      "markTransactionPaid:(id,paymentMethod)=>transactionRepository.markTransactionPaid(pool,id,paymentMethod)",
    ),
  );
  assert.ok(
    wiring.includes(
      "refundTransaction:id=>transactionRepository.refundTransaction(pool,id)",
    ),
  );
  for (const name of [
    "getTransactionList",
    "getTransaction",
    "markTransactionPaid",
    "refundTransaction",
  ]) {
    assert.ok(
      wiring.includes(`exportconst${name}=transactionService.${name}`),
      name,
    ); // (the spaces are removed above)
  }
});

// The wiring file imports the real MySQL pool. If that cannot load here (no mysql2 or no server/.env) the next test
// is SKIPPED instead of failing, like the other tests that need the pool.
let wiring = null;
try {
  wiring = await import("../src/business/services/transactionService.js");
} catch {
  wiring = null;
}
const skipWiring =
  wiring === null
    ? "the MySQL pool cannot be loaded here (needs mysql2 and server/.env)"
    : false;

test(
  "the real wiring loads and exports the four functions",
  { skip: skipWiring },
  () => {
    assert.deepEqual(Object.keys(wiring).sort(), [
      "getTransaction",
      "getTransactionList",
      "markTransactionPaid",
      "refundTransaction",
    ]);
    for (const name of Object.keys(wiring))
      assert.equal(typeof wiring[name], "function", name);
  },
);
