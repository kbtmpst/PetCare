// BUSINESS LAYER: transactions (payments), using the REAL backend (/api/transactions) through the data layer.
// This sits NEXT TO the old mock transactionService.js, which stays because the Dashboard and Analytics still use it.
//
// This file does only three things:
//   getTransactions()                         reads the list
//   markTransactionPaid(id, paymentMethod)    Pending -> Paid
//   refundTransaction(id)                     Paid -> Refunded
//
// What it checks BEFORE sending anything: the id (a plain positive whole number) and, for marking as paid, the
// payment method (exactly "Cash", "GCash" or "Card"). A bad value is turned away here and the repository is never called.
// The refusal is thrown as an ApiError with status 400, the same shape the backend uses for a 400
// (message "Validation failed. Please check the fields." and errors = { id } or { paymentMethod }),
// so the page handles a local refusal and a server 400 in the same way.
//
// What it does NOT do:
//   - decide which status may change to which (Pending -> Paid, Paid -> Refunded) or who may refund.
//     The backend is the only authority and answers 403, 404 or 409, with its own message.
//   - catch or reword errors. Any error from the repository (ApiError with its status and message,
//     or anything else) goes to the caller exactly as it came.
//   - add pet or owner names, filter or total the list (that comes in a later batch).
import * as transactionApiRepository from "../../data/repositories/transactionApiRepository.js";
import { ApiError } from "../../data/api/apiClient.js";

// The payment methods the backend accepts (capital letters matter).
const PAYMENT_METHODS = ["Cash", "GCash", "Card"];

const MAX_ID = 4294967295; // the largest value of the backend's id column

// "7" or 7 -> 7. Anything that is not a plain positive whole number ("abc", "0", "-1", "1.5", "", [7], null) -> null.
function parseId(value) {
  if (typeof value !== "number" && typeof value !== "string") return null; // an array like [7] must not count as 7
  const text = String(value);
  if (!/^[1-9]\d*$/.test(text)) return null;
  const id = Number(text);
  return id <= MAX_ID ? id : null;
}

// A refusal that has the same shape as a backend 400.
function validationError(errors) {
  return new ApiError(
    "Validation failed. Please check the fields.",
    400,
    errors,
  );
}

function requireId(value) {
  const id = parseId(value);
  if (id === null)
    throw validationError({
      id: "The transaction id must be a positive whole number.",
    });
  return id;
}

// All transactions, as the backend sends them (newest first).
export async function getTransactions() {
  return transactionApiRepository.getTransactions();
}

// Pending -> Paid. Returns the updated transaction.
export async function markTransactionPaid(id, paymentMethod) {
  const transactionId = requireId(id);
  if (
    typeof paymentMethod !== "string" ||
    !PAYMENT_METHODS.includes(paymentMethod)
  ) {
    throw validationError({
      paymentMethod: `Payment method must be one of: ${PAYMENT_METHODS.join(", ")}.`,
    });
  }
  return transactionApiRepository.markTransactionPaid(
    transactionId,
    paymentMethod,
  );
}

// Paid -> Refunded. Returns the updated transaction. (Only an admin may do this: the backend answers 403 otherwise.)
export async function refundTransaction(id) {
  const transactionId = requireId(id);
  return transactionApiRepository.refundTransaction(transactionId);
}
