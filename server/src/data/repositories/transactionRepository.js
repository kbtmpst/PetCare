// DATA LAYER: SQL for the "transactions" (payments) table. Nothing in this file decides rules (who may do
// what, which payment methods exist ...). It only reads and writes rows.
// Values always go into the "?" placeholders (never glued into the SQL text), which protects against SQL injection.
//
// Every function takes "db" as its FIRST argument: anything that has query(sql, params), so either the shared
// pool (a plain read or a single update) or the CONNECTION of a running database transaction (so the work is
// saved, or undone, together with other changes). This file does not import the pool itself, which keeps it
// testable with a fake connection and lets the caller choose.
//
// The table's rules (the database enforces them too):
//   status          Pending, Paid or Refunded
//   payment_method  Cash, GCash, Card or NULL
//   CHECK           Pending has NULL payment_method and paid_date; Paid and Refunded have both filled in
//   appointment_id  UNIQUE: one payment record per appointment

// What the update functions answer with in "outcome" (see markTransactionPaid and refundTransaction).
export const UPDATE_OUTCOME = {
  UPDATED: "updated", // the row was changed
  NOT_FOUND: "not_found", // no transaction has this id
  WRONG_STATUS: "wrong_status", // the transaction exists, but is not in the status this change needs (it is stale)
};

const COLUMNS =
  "id, appointment_id, service_name, amount, payment_method, status, transaction_date, paid_date";

// Turns a database row into the object the rest of the app uses.
// MySQL sends DECIMAL as text ("450.00"), so convert it. A Pending payment has NULL payment_method and paid_date;
// they become "" (the same as the frontend uses for "not given"). The dates arrive as text like "2026-11-30"
// because the pool uses dateStrings: true.
function toTransaction(row) {
  return {
    id: row.id,
    appointmentId: row.appointment_id,
    serviceName: row.service_name,
    amount: Number(row.amount),
    paymentMethod: row.payment_method ?? "",
    status: row.status,
    date: row.transaction_date,
    paidDate: row.paid_date ?? "",
  };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

// All transactions, newest first (by transaction date, then by id so the order never jumps around).
export async function getTransactions(db) {
  const [rows] = await db.query(
    `SELECT ${COLUMNS} FROM transactions ORDER BY transaction_date DESC, id DESC`,
  );
  return rows.map(toTransaction);
}

// One transaction, or null when there is no transaction with this id.
export async function getTransactionById(db, id) {
  const [rows] = await db.query(
    `SELECT ${COLUMNS} FROM transactions WHERE id = ?`,
    [id],
  );
  return rows.length > 0 ? toTransaction(rows[0]) : null;
}

// ---------------------------------------------------------------------------
// Changing the payment status
// ---------------------------------------------------------------------------

// When an UPDATE changed no row, find out why: the transaction does not exist, or it is not in the needed status.
async function explainNoChange(db, id) {
  const transaction = await getTransactionById(db, id);
  if (transaction === null)
    return { outcome: UPDATE_OUTCOME.NOT_FOUND, transaction: null };
  return { outcome: UPDATE_OUTCOME.WRONG_STATUS, transaction };
}

// Pending -> Paid, with the payment method and TODAY's date, all in ONE statement.
// "AND status = 'Pending'" is what makes it safe: if two requests try at the same moment (or a page is out of date),
// only the first one changes the row, and the other finds the status already changed and changes nothing.
// paid_date comes from the database (CURDATE(), in the time zone the pool sets for every connection), never from the browser.
// The caller must pass a payment method the table accepts (Cash, GCash or Card); the table rejects anything else.
//
// Returns { outcome, transaction }:
//   UPDATED       transaction = the row as it is now (Paid)
//   NOT_FOUND     transaction = null
//   WRONG_STATUS  transaction = the row as it is now (already Paid or Refunded)
export async function markTransactionPaid(db, id, paymentMethod) {
  const [result] = await db.query(
    "UPDATE transactions SET status = 'Paid', payment_method = ?, paid_date = CURDATE() WHERE id = ? AND status = 'Pending'",
    [paymentMethod, id],
  );
  if (result.affectedRows === 1) {
    return {
      outcome: UPDATE_OUTCOME.UPDATED,
      transaction: await getTransactionById(db, id),
    };
  }
  return explainNoChange(db, id);
}

// Paid -> Refunded. Only the status changes: the payment method and the paid date stay exactly as they were
// (the table requires them for a Refunded payment). "AND status = 'Paid'" makes a second refund change nothing.
// Returns { outcome, transaction } in the same way as markTransactionPaid.
export async function refundTransaction(db, id) {
  const [result] = await db.query(
    "UPDATE transactions SET status = 'Refunded' WHERE id = ? AND status = 'Paid'",
    [id],
  );
  if (result.affectedRows === 1) {
    return {
      outcome: UPDATE_OUTCOME.UPDATED,
      transaction: await getTransactionById(db, id),
    };
  }
  return explainNoChange(db, id);
}

// ---------------------------------------------------------------------------
// Creating (used by the Appointments business layer)
// ---------------------------------------------------------------------------

// Creates the Pending payment record of a completed appointment.
// It takes the CONNECTION of a running database transaction, so the payment is saved (or undone) together with
// the appointment's status change.
//   serviceName: the service name at this moment (a snapshot: renaming the service later does not change it)
//   amount:      the appointment's own price (a snapshot too)
// A Pending transaction has no payment method and no paid date (the table's CHECK rule). transaction_date is
// filled by the database. A second transaction for the same appointment throws "ER_DUP_ENTRY"
// (the appointment_id column is UNIQUE).
export async function createPendingTransaction(
  connection,
  { appointmentId, serviceName, amount },
) {
  const [result] = await connection.query(
    "INSERT INTO transactions (appointment_id, service_name, amount, status) VALUES (?, ?, ?, 'Pending')",
    [appointmentId, serviceName, amount],
  );
  return result.insertId;
}
