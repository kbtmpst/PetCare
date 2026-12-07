// BUSINESS LAYER: checks the data sent to the Transactions API.
// These functions only check values. They never touch the database or Express.
// They return an object of error messages (empty = OK), like the other validators.
// The lists match the ENUM columns of the "transactions" table and the frontend's payment form.
//
// The body is only allowed to choose: paymentMethod (and only when marking a payment as paid).
// Everything else a client might send (amount, status, paidDate, date, id ...) is IGNORED here:
// the amount is a snapshot taken when the appointment was completed, the status follows the rules of the business
// service, and the paid date is set by the database.

// The allowed statuses (the ENUM list of the transactions table).
export const TRANSACTION_STATUSES = ["Pending", "Paid", "Refunded"];

// The allowed payment methods (the ENUM list of the transactions table).
export const PAYMENT_METHODS = ["Cash", "GCash", "Card"];

const MAX_ID = 4294967295; // the largest value of the INT UNSIGNED id column

// "5" -> 5. Anything that is not a plain positive whole number (like "abc", "0", "1.5", "-2") -> null.
export function parseId(value) {
  if (typeof value !== "number" && typeof value !== "string") return null; // an array like [7] must not count as 7
  const text = String(value);
  if (!/^[1-9]\d*$/.test(text)) return null;
  const id = Number(text);
  return id <= MAX_ID ? id : null;
}

// Checks the body of PATCH /api/transactions/:id/pay: { paymentMethod: "GCash" }.
// Returns { errors, paymentMethod }. "paymentMethod" is only meant to be used when errors is empty.
// The value must be exactly one of PAYMENT_METHODS (capital letters matter, nothing is trimmed or guessed).
export function validatePaymentInput(body) {
  const errors = {};
  const input =
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? body
      : {};
  const method = input.paymentMethod;

  if (method === undefined || method === null || method === "") {
    errors.paymentMethod = "Payment method is required.";
  } else if (typeof method !== "string" || !PAYMENT_METHODS.includes(method)) {
    errors.paymentMethod = `Payment method must be one of: ${PAYMENT_METHODS.join(", ")}.`;
  }

  return { errors, paymentMethod: errors.paymentMethod ? undefined : method };
}
