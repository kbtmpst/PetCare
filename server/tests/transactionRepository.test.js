// Tests for the transactions (payments) SQL, using a FAKE connection (no MySQL).
// They prove the SQL text, the parameters, how rows become objects, and how the conditional updates answer.
// They do NOT prove MySQL accepts the statements (the enum, the CHECK rule and CURDATE() belong to the real database).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  UPDATE_OUTCOME,
  createPendingTransaction,
  getTransactionById,
  getTransactions,
  markTransactionPaid,
  refundTransaction,
} from "../src/data/repositories/transactionRepository.js";

function fakeConnection(insertId = 7) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql, params });
      return [{ insertId }];
    },
  };
}

test("creates a Pending payment record with the appointment id, service name snapshot and amount snapshot", async () => {
  const connection = fakeConnection(7);
  const id = await createPendingTransaction(connection, {
    appointmentId: 12,
    serviceName: "Full Groom",
    amount: 650,
  });
  assert.equal(id, 7);
  assert.equal(connection.calls.length, 1);
  const { sql, params } = connection.calls[0];
  assert.match(
    sql,
    /INSERT INTO transactions \(appointment_id, service_name, amount, status\) VALUES \(\?, \?, \?, 'Pending'\)/,
  );
  assert.deepEqual(params, [12, "Full Groom", 650]);
});

test("values go into placeholders, never into the SQL text (SQL injection safe)", async () => {
  const connection = fakeConnection();
  await createPendingTransaction(connection, {
    appointmentId: 1,
    serviceName: "x'); DROP TABLE transactions;--",
    amount: 1,
  });
  assert.equal(connection.calls[0].sql.includes("DROP"), false);
  assert.equal(
    connection.calls[0].params[1],
    "x'); DROP TABLE transactions;--",
  );
});

test("a Pending record sets no payment method and no paid date (the table's CHECK rule)", async () => {
  const connection = fakeConnection();
  await createPendingTransaction(connection, {
    appointmentId: 1,
    serviceName: "x",
    amount: 1,
  });
  assert.equal(/payment_method|paid_date/.test(connection.calls[0].sql), false);
});

test("a database error (for example a duplicate appointment_id) is not swallowed", async () => {
  const failure = Object.assign(new Error("Duplicate entry"), {
    code: "ER_DUP_ENTRY",
  });
  const connection = {
    query: async () => {
      throw failure;
    },
  };
  await assert.rejects(
    createPendingTransaction(connection, {
      appointmentId: 1,
      serviceName: "x",
      amount: 1,
    }),
    (error) => error === failure,
  );
});

// ===============================================================================================================
// Reading, and the conditional Mark Paid / Refund updates (the original createPendingTransaction tests are above)
// ===============================================================================================================

const squash = (sql) => sql.replace(/\s+/g, " ").trim();

// A fake db that answers with a list of results: the 1st query gets answers[0], the 2nd gets answers[1] ...
function scriptedDb(answers) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql: squash(sql), params });
      if (calls.length > answers.length)
        throw new Error(`unexpected extra query: ${squash(sql)}`);
      return answers[calls.length - 1];
    },
  };
}

const PENDING_ROW = {
  id: 7,
  appointment_id: 19,
  service_name: "Flea & Tick Care",
  amount: "450.00",
  payment_method: null,
  status: "Pending",
  transaction_date: "2026-11-30",
  paid_date: null,
};
const PAID_ROW = {
  ...PENDING_ROW,
  payment_method: "GCash",
  status: "Paid",
  paid_date: "2026-11-30",
};
const REFUNDED_ROW = { ...PAID_ROW, status: "Refunded" };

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
  paymentMethod: "GCash",
  status: "Paid",
  paidDate: "2026-11-30",
};
const REFUNDED = { ...PAID, status: "Refunded" };

// ---- getTransactions -------------------------------------------------------------------------------------------

test("getTransactions reads every transaction, newest first (by date, then id), with no filter and no parameters", async () => {
  const db = scriptedDb([[[]]]);
  await getTransactions(db);
  assert.equal(db.calls.length, 1);
  const { sql, params } = db.calls[0];
  assert.match(
    sql,
    /^SELECT id, appointment_id, service_name, amount, payment_method, status, transaction_date, paid_date FROM transactions ORDER BY transaction_date DESC, id DESC$/,
  );
  assert.equal(/WHERE/i.test(sql), false);
  assert.equal(params, undefined);
});

test("getTransactions turns rows into objects: DECIMAL text to a number, NULL method and paid date to empty text, dates stay text", async () => {
  const db = scriptedDb([[[PAID_ROW, PENDING_ROW, REFUNDED_ROW]]]);
  const list = await getTransactions(db);
  assert.deepEqual(list, [PAID, PENDING, REFUNDED]);
  assert.equal(typeof list[0].amount, "number");
  assert.equal(list[1].paymentMethod, "");
  assert.equal(list[1].paidDate, "");
});

test("getTransactions keeps the order the database returned (the ORDER BY decides it) and handles an empty table", async () => {
  const rows = [
    { ...PENDING_ROW, id: 9 },
    { ...PENDING_ROW, id: 8 },
    { ...PENDING_ROW, id: 7 },
  ];
  assert.deepEqual(
    (await getTransactions(scriptedDb([[rows]]))).map((t) => t.id),
    [9, 8, 7],
  );
  assert.deepEqual(await getTransactions(scriptedDb([[[]]])), []);
});

test("an amount with cents stays exact as a number", async () => {
  const [transaction] = await getTransactions(
    scriptedDb([[[{ ...PENDING_ROW, amount: "1234.50" }]]]),
  );
  assert.equal(transaction.amount, 1234.5);
});

// ---- getTransactionById ----------------------------------------------------------------------------------------

test("getTransactionById reads one row by id through a placeholder", async () => {
  const db = scriptedDb([[[PENDING_ROW]]]);
  const transaction = await getTransactionById(db, 7);
  assert.deepEqual(transaction, PENDING);
  assert.match(db.calls[0].sql, /FROM transactions WHERE id = \?$/);
  assert.deepEqual(db.calls[0].params, [7]);
});

test("getTransactionById answers null when there is no such transaction", async () => {
  assert.equal(await getTransactionById(scriptedDb([[[]]]), 999), null);
});

test("an id with SQL in it only ever travels as a parameter", async () => {
  const db = scriptedDb([[[]]]);
  await getTransactionById(db, "1; DROP TABLE transactions");
  assert.equal(db.calls[0].sql.includes("DROP"), false);
  assert.deepEqual(db.calls[0].params, ["1; DROP TABLE transactions"]);
});

// ---- markTransactionPaid ---------------------------------------------------------------------------------------

test("markTransactionPaid: ONE conditional UPDATE sets status, payment method and the database's own date, only where the status is Pending", async () => {
  const db = scriptedDb([[{ affectedRows: 1 }], [[PAID_ROW]]]);
  const result = await markTransactionPaid(db, 7, "GCash");
  const update = db.calls[0];
  assert.equal(
    update.sql,
    "UPDATE transactions SET status = 'Paid', payment_method = ?, paid_date = CURDATE() WHERE id = ? AND status = 'Pending'",
  );
  assert.deepEqual(update.params, ["GCash", 7]); // method first, id second: the order of the placeholders
  assert.equal(update.params.length, 2); // no date is passed: paid_date comes from CURDATE() in the database
  assert.deepEqual(result, {
    outcome: UPDATE_OUTCOME.UPDATED,
    transaction: PAID,
  });
  assert.equal(db.calls.length, 2); // the UPDATE, then one read to return the row as it is now
  assert.match(db.calls[1].sql, /FROM transactions WHERE id = \?$/);
  assert.deepEqual(db.calls[1].params, [7]);
});

test("markTransactionPaid: no transaction with that id gives NOT_FOUND (and no transaction)", async () => {
  const db = scriptedDb([[{ affectedRows: 0 }], [[]]]);
  assert.deepEqual(await markTransactionPaid(db, 999, "Cash"), {
    outcome: UPDATE_OUTCOME.NOT_FOUND,
    transaction: null,
  });
  assert.equal(db.calls.length, 2);
});

test("markTransactionPaid: an existing transaction that is not Pending gives WRONG_STATUS with the row as it is now", async () => {
  for (const [row, expected] of [
    [PAID_ROW, PAID],
    [REFUNDED_ROW, REFUNDED],
  ]) {
    const db = scriptedDb([[{ affectedRows: 0 }], [[row]]]);
    assert.deepEqual(await markTransactionPaid(db, 7, "Cash"), {
      outcome: UPDATE_OUTCOME.WRONG_STATUS,
      transaction: expected,
    });
  }
});

test("markTransactionPaid: the payment method goes into a placeholder, never into the SQL text", async () => {
  const db = scriptedDb([[{ affectedRows: 0 }], [[]]]);
  await markTransactionPaid(db, 7, "Cash'; DROP TABLE transactions;--");
  assert.equal(db.calls[0].sql.includes("DROP"), false);
  assert.equal(db.calls[0].params[0], "Cash'; DROP TABLE transactions;--");
});

test("markTransactionPaid: a database error (for example the enum or CHECK rule) is not swallowed", async () => {
  const failure = Object.assign(new Error("Check constraint violated"), {
    code: "ER_CHECK_CONSTRAINT_VIOLATED",
  });
  const db = {
    query: async () => {
      throw failure;
    },
  };
  await assert.rejects(
    markTransactionPaid(db, 7, "Cash"),
    (error) => error === failure,
  );
});

// ---- refundTransaction -----------------------------------------------------------------------------------------

test("refundTransaction: ONE conditional UPDATE that changes only the status, and only where the status is Paid", async () => {
  const db = scriptedDb([[{ affectedRows: 1 }], [[REFUNDED_ROW]]]);
  const result = await refundTransaction(db, 7);
  const update = db.calls[0];
  assert.equal(
    update.sql,
    "UPDATE transactions SET status = 'Refunded' WHERE id = ? AND status = 'Paid'",
  );
  assert.deepEqual(update.params, [7]);
  assert.equal(/payment_method|paid_date/.test(update.sql), false); // the method and the paid date are left as they were
  assert.deepEqual(result, {
    outcome: UPDATE_OUTCOME.UPDATED,
    transaction: REFUNDED,
  });
  assert.equal(result.transaction.paymentMethod, "GCash");
  assert.equal(result.transaction.paidDate, "2026-11-30");
  assert.equal(db.calls.length, 2);
});

test("refundTransaction: no such transaction gives NOT_FOUND; a Pending or already Refunded one gives WRONG_STATUS", async () => {
  assert.deepEqual(
    await refundTransaction(scriptedDb([[{ affectedRows: 0 }], [[]]]), 999),
    { outcome: UPDATE_OUTCOME.NOT_FOUND, transaction: null },
  );
  assert.deepEqual(
    await refundTransaction(
      scriptedDb([[{ affectedRows: 0 }], [[PENDING_ROW]]]),
      7,
    ),
    { outcome: UPDATE_OUTCOME.WRONG_STATUS, transaction: PENDING },
  );
  assert.deepEqual(
    await refundTransaction(
      scriptedDb([[{ affectedRows: 0 }], [[REFUNDED_ROW]]]),
      7,
    ),
    { outcome: UPDATE_OUTCOME.WRONG_STATUS, transaction: REFUNDED },
  );
});

test("refundTransaction: the id travels as a parameter, and a database error is not swallowed", async () => {
  const db = scriptedDb([[{ affectedRows: 0 }], [[]]]);
  await refundTransaction(db, "7 OR 1=1");
  assert.deepEqual(db.calls[0].params, ["7 OR 1=1"]);
  assert.equal(db.calls[0].sql.includes("OR 1=1"), false);

  const failure = new Error("connection lost");
  await assert.rejects(
    refundTransaction(
      {
        query: async () => {
          throw failure;
        },
      },
      7,
    ),
    (error) => error === failure,
  );
});

// ---- the conditions really decide (a tiny in-memory table that obeys the "AND status = '...'" part of the SQL) --------

// This fake reads the status condition from the SQL text itself, so if the condition were missing or wrong in the
// repository, these tests would see a second update succeed.
function inMemoryTable(initialRow) {
  const row = { ...initialRow };
  return {
    row,
    query: async (sql, params) => {
      const text = squash(sql);
      if (text.startsWith("SELECT"))
        return [row.id === params[0] ? [{ ...row }] : []];
      const condition = /AND status = '(\w+)'$/.exec(text)?.[1]; // undefined when the SQL has no status condition
      const id = params.at(-1);
      if (
        row.id !== id ||
        (condition !== undefined && row.status !== condition)
      )
        return [{ affectedRows: 0 }];
      if (text.includes("SET status = 'Paid'"))
        Object.assign(row, {
          status: "Paid",
          payment_method: params[0],
          paid_date: "2026-11-30",
        });
      if (text.includes("SET status = 'Refunded'")) row.status = "Refunded";
      return [{ affectedRows: 1 }];
    },
  };
}

test("two Mark Paid requests for the same Pending transaction: only the first one changes it", async () => {
  const table = inMemoryTable(PENDING_ROW);
  const first = await markTransactionPaid(table, 7, "Cash");
  const second = await markTransactionPaid(table, 7, "Card");
  assert.equal(first.outcome, UPDATE_OUTCOME.UPDATED);
  assert.equal(second.outcome, UPDATE_OUTCOME.WRONG_STATUS);
  assert.equal(table.row.payment_method, "Cash"); // the second request did not overwrite the method
  assert.equal(second.transaction.paymentMethod, "Cash");
});

test("two Refund requests for the same Paid transaction: only the first one changes it", async () => {
  const table = inMemoryTable(PAID_ROW);
  assert.equal(
    (await refundTransaction(table, 7)).outcome,
    UPDATE_OUTCOME.UPDATED,
  );
  assert.equal(
    (await refundTransaction(table, 7)).outcome,
    UPDATE_OUTCOME.WRONG_STATUS,
  );
});

test("the whole life of a payment: Pending -> Paid -> Refunded, and every other move is refused", async () => {
  const table = inMemoryTable(PENDING_ROW);
  assert.equal(
    (await refundTransaction(table, 7)).outcome,
    UPDATE_OUTCOME.WRONG_STATUS,
  ); // Pending cannot be refunded
  assert.equal(table.row.status, "Pending");

  const paid = await markTransactionPaid(table, 7, "GCash");
  assert.equal(paid.outcome, UPDATE_OUTCOME.UPDATED);
  assert.equal(paid.transaction.status, "Paid");
  assert.equal(paid.transaction.paidDate, "2026-11-30");
  assert.equal(
    (await markTransactionPaid(table, 7, "Cash")).outcome,
    UPDATE_OUTCOME.WRONG_STATUS,
  ); // Paid cannot be paid again

  const refunded = await refundTransaction(table, 7);
  assert.equal(refunded.outcome, UPDATE_OUTCOME.UPDATED);
  assert.equal(refunded.transaction.status, "Refunded");
  assert.equal(refunded.transaction.paymentMethod, "GCash"); // kept
  assert.equal(refunded.transaction.paidDate, "2026-11-30"); // kept
  assert.equal(
    (await markTransactionPaid(table, 7, "Cash")).outcome,
    UPDATE_OUTCOME.WRONG_STATUS,
  ); // Refunded is final
  assert.equal(
    (await refundTransaction(table, 7)).outcome,
    UPDATE_OUTCOME.WRONG_STATUS,
  );
});

test("a transaction id that does not exist is NOT_FOUND for both updates", async () => {
  const table = inMemoryTable(PENDING_ROW);
  assert.equal(
    (await markTransactionPaid(table, 404, "Cash")).outcome,
    UPDATE_OUTCOME.NOT_FOUND,
  );
  assert.equal(
    (await refundTransaction(table, 404)).outcome,
    UPDATE_OUTCOME.NOT_FOUND,
  );
});

// ---- scope and compatibility -----------------------------------------------------------------------------------

test("the outcomes are three different values", () => {
  assert.deepEqual(UPDATE_OUTCOME, {
    UPDATED: "updated",
    NOT_FOUND: "not_found",
    WRONG_STATUS: "wrong_status",
  });
});

const repositorySource = readFileSync(
  new URL("../src/data/repositories/transactionRepository.js", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

test("there is no delete: no DELETE SQL and no delete function, and no other SQL than reads, the two updates and the insert", async () => {
  const module =
    await import("../src/data/repositories/transactionRepository.js");
  assert.deepEqual(Object.keys(module).sort(), [
    "UPDATE_OUTCOME",
    "createPendingTransaction",
    "getTransactionById",
    "getTransactions",
    "markTransactionPaid",
    "refundTransaction",
  ]);
  assert.equal(
    /DELETE\s+FROM|TRUNCATE|DROP\s+TABLE/i.test(
      repositorySource.replace(/\/\/.*$/gm, ""),
    ),
    false,
  );
});

test("the repository does not import the database pool (the caller passes the connection), and it never sets paid_date from JavaScript", () => {
  const code = repositorySource.replace(/\/\/.*$/gm, ""); // the code without its comments
  assert.equal(/\bimport\b[^;]*pool/i.test(code), false);
  assert.equal(/new Date|Date\.now|toISOString/.test(code), false);
});

test("COMPATIBILITY: the appointment repository still creates the payment record through createPendingTransaction(connection, ...)", () => {
  const source = readFileSync(
    new URL(
      "../src/data/repositories/appointmentRepository.js",
      import.meta.url,
    ),
    "utf8",
  );
  // A code formatter may wrap lines, add trailing commas or change the quotes, so compare the code with all
  // whitespace, comments and trailing commas removed. The words and their ORDER must still be exactly right.
  const code = source
    .replace(/\/\/.*$/gm, "") // comments
    .replace(/\s+/g, "") // all whitespace
    .replace(/,(?=[)}\]])/g, "") // trailing commas
    .replace(/'/g, '"'); // quote style
  // 1. the function is imported from the transactions repository
  assert.ok(
    code.includes(
      'import{createPendingTransaction}from"./transactionRepository.js"',
    ),
    "createPendingTransaction must be imported from ./transactionRepository.js",
  );
  // 2. insertTransaction takes { appointmentId, serviceName, amount } and passes the SAME connection and the same three values on
  assert.ok(
    code.includes(
      "asyncinsertTransaction({appointmentId,serviceName,amount}){returncreatePendingTransaction(connection,{appointmentId,serviceName,amount})",
    ),
    "insertTransaction must return createPendingTransaction(connection, { appointmentId, serviceName, amount })",
  );
  // 3. and it is the only place that calls it
  assert.equal(code.split("createPendingTransaction(").length - 1, 1);
});

// The next test goes through the real appointment repository, which imports the MySQL pool. If that cannot load here
// (no mysql2 or no server/.env) it is SKIPPED instead of failing, like the other repository tests.
let appointmentRepository = null;
try {
  appointmentRepository =
    await import("../src/data/repositories/appointmentRepository.js");
} catch {
  appointmentRepository = null;
}
const skipAppointmentRepository =
  appointmentRepository === null
    ? "the MySQL pool cannot be loaded here (needs mysql2 and server/.env)"
    : false;

test(
  "COMPATIBILITY: tx.insertTransaction from the appointment repository still sends the same INSERT with the same parameters",
  { skip: skipAppointmentRepository },
  async () => {
    const calls = [];
    const connection = {
      query: async (sql, params) => {
        calls.push({ sql: squash(sql), params });
        return [{ insertId: 7 }];
      },
    };
    const id = await appointmentRepository
      .createTransactionQueries(connection)
      .insertTransaction({
        appointmentId: 19,
        serviceName: "Flea & Tick Care",
        amount: 450,
      });
    assert.equal(id, 7);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].sql,
      "INSERT INTO transactions (appointment_id, service_name, amount, status) VALUES (?, ?, ?, 'Pending')",
    );
    assert.deepEqual(calls[0].params, [19, "Flea & Tick Care", 450]);
  },
);
