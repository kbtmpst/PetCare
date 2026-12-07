// BUSINESS LAYER: the rules for transactions (payments).
// This file only contains the LOGIC. The thing it needs (the transaction repository) is handed in as "deps", so the
// tests can give it a fake version and run without MySQL. transactionService.js plugs in the real one.
// Nothing here knows about Express, requests or responses.
//
// WHO IS ASKING: every function takes an "actor" = { role, customerId }. The route layer builds it from the logged-in
// user (req.user), never from the request body. Only admin and staff work with transactions at all:
//   list and view     admin, staff
//   mark as paid      admin, staff
//   refund            admin only
// A customer (or any other role) is always "forbidden". A forbidden actor is turned away FIRST, before the id or
// the body is even looked at, and without touching the repository.
//
// Every function returns a result object, never throws for a "normal" problem:
//   { ok: true, ... }                                          it worked
//   { ok: false, type: "validation", message, errors }         the input is wrong              (HTTP 400)
//   { ok: false, type: "forbidden", message }                  not allowed for this actor       (HTTP 403)
//   { ok: false, type: "notFound", message }                   the transaction is missing       (HTTP 404)
//   { ok: false, type: "conflict", message }                   the transaction is not in the status this needs (HTTP 409)
// Any other error (for example a database error) is NOT turned into a result: it is thrown to the caller.
//
// Rules:
//   - a Pending payment can be marked as paid with a payment method (Cash, GCash or Card): it becomes Paid
//   - only a Paid payment can be refunded: it becomes Refunded
//   - Refunded is final; the method and the paid date are kept when a payment is refunded
//   - the paid date is set by the database, never by the client or by this service
//   - the amount, service name and appointment of a transaction can never be changed here
//   - transactions are created only when an appointment is completed (see the appointment service) and are never deleted
//   - the status check is done by the repository in the SAME statement as the change, so two requests at the same
//     moment cannot both succeed
import { UPDATE_OUTCOME } from "../../data/repositories/transactionRepository.js";
import {
  parseId,
  validatePaymentInput,
} from "../validators/transactionValidator.js";

const ROLES = ["admin", "staff", "customer"];
const CAN_VIEW = ["admin", "staff"];
const CAN_MARK_PAID = ["admin", "staff"];
const CAN_REFUND = ["admin"];

// ---------------------------------------------------------------------------
// Small result helpers
// ---------------------------------------------------------------------------

function validationFailure(errors) {
  return {
    ok: false,
    type: "validation",
    message: "Validation failed. Please check the fields.",
    errors,
  };
}

function forbidden() {
  return {
    ok: false,
    type: "forbidden",
    message: "You do not have permission to do this.",
  };
}

function transactionNotFound(id) {
  return {
    ok: false,
    type: "notFound",
    message: `Transaction ${id} was not found.`,
  };
}

function conflict(message) {
  return { ok: false, type: "conflict", message };
}

// deps = {
//   transactions: { getTransactions(), getTransactionById(id), markTransactionPaid(id, paymentMethod), refundTransaction(id) }
//                 (the transaction repository, with the database already connected)
// }
export function createTransactionService({ transactions }) {
  // -------------------------------------------------------------------------
  // The actor
  // -------------------------------------------------------------------------

  // Checks the actor and returns its role. A missing actor or an unknown role is a programming mistake in the caller,
  // so it throws (and the request ends as a 500) instead of guessing and letting someone in.
  function readActor(actor) {
    if (
      actor === null ||
      typeof actor !== "object" ||
      !ROLES.includes(actor.role)
    ) {
      throw new Error(
        `The transaction service needs an actor with a role of: ${ROLES.join(", ")}.`,
      );
    }
    return actor.role;
  }

  // Reads the :id from the URL. Returns { id } or { failure }.
  function readId(idText) {
    const id = parseId(idText);
    if (id === null)
      return {
        failure: validationFailure({
          id: "The transaction id must be a positive whole number.",
        }),
      };
    return { id };
  }

  // Turns the answer of a conditional update (see transactionRepository.js) into a result.
  //   whyNot(status) = the 409 message for a transaction that is in the wrong status
  function resultOfUpdate(answer, id, whyNot) {
    switch (answer.outcome) {
      case UPDATE_OUTCOME.UPDATED:
        return { ok: true, transaction: answer.transaction };
      case UPDATE_OUTCOME.NOT_FOUND:
        return transactionNotFound(id);
      case UPDATE_OUTCOME.WRONG_STATUS:
        return conflict(whyNot(answer.transaction.status));
      default:
        throw new Error(`Unknown update outcome: ${answer.outcome}`);
    }
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  // All transactions, newest first (the repository orders them). There are no filters: the page filters the list.
  async function getTransactionList(actor) {
    if (!CAN_VIEW.includes(readActor(actor))) return forbidden();
    const list = await transactions.getTransactions();
    return { ok: true, transactions: list };
  }

  async function getTransaction(idText, actor) {
    if (!CAN_VIEW.includes(readActor(actor))) return forbidden();
    const read = readId(idText);
    if (read.failure) return read.failure;

    const transaction = await transactions.getTransactionById(read.id);
    if (!transaction) return transactionNotFound(read.id);
    return { ok: true, transaction };
  }

  // -------------------------------------------------------------------------
  // Changing the payment status
  // -------------------------------------------------------------------------

  // Pending -> Paid. body = { paymentMethod: "GCash" }.
  async function markTransactionPaid(idText, body, actor) {
    if (!CAN_MARK_PAID.includes(readActor(actor))) return forbidden();
    const read = readId(idText);
    if (read.failure) return read.failure;

    const { errors, paymentMethod } = validatePaymentInput(body);
    if (Object.keys(errors).length > 0) return validationFailure(errors);

    // The repository changes the row only if it is still Pending (and the database sets the paid date).
    const answer = await transactions.markTransactionPaid(
      read.id,
      paymentMethod,
    );
    return resultOfUpdate(
      answer,
      read.id,
      (status) => `A ${status} transaction cannot be marked as paid.`,
    );
  }

  // Paid -> Refunded. Admin only.
  async function refundTransaction(idText, actor) {
    if (!CAN_REFUND.includes(readActor(actor))) return forbidden();
    const read = readId(idText);
    if (read.failure) return read.failure;

    // The repository changes the row only if it is still Paid, and changes nothing but the status.
    const answer = await transactions.refundTransaction(read.id);
    return resultOfUpdate(answer, read.id, (status) =>
      status === "Pending"
        ? "A Pending transaction cannot be refunded. Nothing has been paid yet."
        : status === "Refunded"
          ? "This transaction was already refunded."
          : `A ${status} transaction cannot be refunded.`,
    );
  }

  return {
    getTransactionList,
    getTransaction,
    markTransactionPaid,
    refundTransaction,
  };
}
