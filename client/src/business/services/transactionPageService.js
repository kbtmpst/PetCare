// BUSINESS LAYER: what the Transactions page needs, using the REAL backend (/api/transactions).
// This sits NEXT TO the old mock transactionService.js, which stays because the Dashboard and Analytics still use it.
//
// The page calls these functions. This file uses:
//   - transactionApiService.js (T5) for the transactions themselves (read, mark as paid, refund)
//   - the appointment, pet and customer API repositories, only to look up the names the table shows
//
// A transaction from the backend has an appointmentId but no names. The names are looked up through it:
//   transaction.appointmentId -> appointment.petId      -> pet
//                             -> appointment.customerId -> customer (the owner the appointment was booked with)
// The service name is NOT looked up: the transaction keeps its own snapshot (transaction.serviceName),
// so renaming a service later does not change an old payment.
//
// What this file does NOT do:
//   - decide which status may change to which, or whether the request is allowed. The backend decides and answers
//     403, 404 or 409 with its own message, and that message is passed on unchanged.
//     (canMarkPaid and canRefund below only decide which BUTTONS to show.)
//   - delete or create anything (a transaction is created by the backend when an appointment is completed)
import * as transactionApiService from "./transactionApiService.js";
import * as appointmentApiRepository from "../../data/repositories/appointmentApiRepository.js";
import * as petApiRepository from "../../data/repositories/petApiRepository.js";
import * as customerApiRepository from "../../data/repositories/customerApiRepository.js";
import { ApiError } from "../../data/api/apiClient.js";

// The allowed choices for the form dropdown and the status filter (one source: the existing validator lists).
export {
  PAYMENT_METHODS,
  TRANSACTION_STATUSES,
} from "../validators/transactionValidator.js";

// ---------------------------------------------------------------------------
// Which buttons to show (the backend still has the last word)
// ---------------------------------------------------------------------------

// Mark as paid: admin and staff, for a Pending transaction. (Only admin and staff can open the page at all.)
export function canMarkPaid(status) {
  return status === "Pending";
}

// Refund: ADMIN ONLY, for a Paid transaction. Staff, customers, a missing role and an unknown role never get the button.
export function canRefund(status, role) {
  return status === "Paid" && role === "admin";
}

// ---------------------------------------------------------------------------
// Reading data
// ---------------------------------------------------------------------------

const fullNameOf = (customer) => `${customer.firstName} ${customer.lastName}`;

// The transaction with the pet and owner added. Nothing else is added or changed.
//   pet = "Pet #id" when the pet cannot be found ("Unknown pet" if even the appointment is missing),
//   customer = "Unknown owner" when the owner cannot be found
function toPageTransaction(transaction, appointments, pets, customers) {
  const appointment = appointments.find(
    (item) => item.id === transaction.appointmentId,
  );
  const pet = appointment
    ? pets.find((item) => item.id === appointment.petId)
    : undefined;
  const owner = appointment
    ? customers.find((item) => item.id === appointment.customerId)
    : undefined;
  return {
    ...transaction,
    customer: owner ? fullNameOf(owner) : "Unknown owner",
    pet: pet
      ? pet.name
      : appointment
        ? `Pet #${appointment.petId}`
        : "Unknown pet",
    species: pet ? pet.species : "",
    service: transaction.serviceName || "Unknown service",
  };
}

// Newest date first, then the highest id first (ids are numbers).
function compareTransactions(a, b) {
  return b.date.localeCompare(a.date) || b.id - a.id;
}

// All transactions with pet, species and owner added. The four requests are sent together.
// If ANY of them fails the error is thrown to the page: nothing is hidden and no half-filled table is shown.
export async function getTransactionList() {
  const [transactions, appointments, pets, customers] = await Promise.all([
    transactionApiService.getTransactions(),
    appointmentApiRepository.getAppointments(),
    petApiRepository.getPets(),
    customerApiRepository.getCustomers(),
  ]);
  return transactions
    .map((transaction) =>
      toPageTransaction(transaction, appointments, pets, customers),
    )
    .sort(compareTransactions);
}

// ---------------------------------------------------------------------------
// Calculations for the page
// ---------------------------------------------------------------------------

// The numbers on the summary cards. They are calculated from the list, never typed in by hand.
export function getTransactionSummary(transactions) {
  const sumOf = (status) =>
    transactions
      .filter((t) => t.status === status)
      .reduce((sum, t) => sum + t.amount, 0);
  const countOf = (status) =>
    transactions.filter((t) => t.status === status).length;

  return {
    totalRevenue: sumOf("Paid"),
    totalTransactions: transactions.length,
    pendingCount: countOf("Pending"),
    pendingAmount: sumOf("Pending"),
    refundedCount: countOf("Refunded"),
    refundedAmount: sumOf("Refunded"),
  };
}

// filters = { search, status, date }. Search matches the transaction id, appointment id, owner, pet or service.
// Ids are numbers, so every value is turned into text first. An empty filter means "do not filter by this".
export function filterTransactions(transactions, filters) {
  const term = String(filters.search ?? "")
    .trim()
    .toLowerCase();
  const status = filters.status ?? "";
  const date = filters.date ?? "";

  return transactions.filter((transaction) => {
    const matchesSearch =
      term === "" ||
      [
        transaction.id,
        transaction.appointmentId,
        transaction.customer,
        transaction.pet,
        transaction.service,
      ].some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(term),
      );
    const matchesStatus = status === "" || transaction.status === status;
    const matchesDate = date === "" || transaction.date === date;

    return matchesSearch && matchesStatus && matchesDate;
  });
}

// ---------------------------------------------------------------------------
// Changing a transaction
// ---------------------------------------------------------------------------

// Anything that is not an ApiError is a bug, not a normal problem: it is not hidden.
function apiErrorOrThrow(error) {
  if (!(error instanceof ApiError)) throw error;
  return error;
}

// 404 (the transaction is gone) and 409 (it is no longer in the right status) mean the page was out of date.
const isStale = (error) => error.status === 404 || error.status === 409;

// Pending -> Paid. Returns { ok: true, transaction } or { ok: false, errors, stale }.
//   errors.paymentMethod   a problem with the chosen method (a local check or a backend 400)
//   errors.general         any other message, exactly as the backend (or the network layer) worded it
//   stale: true            404 or 409: the page should close the form, show the message and reload the list
export async function markPaid(id, paymentMethod) {
  try {
    const transaction = await transactionApiService.markTransactionPaid(
      id,
      paymentMethod,
    );
    return { ok: true, transaction };
  } catch (caught) {
    const error = apiErrorOrThrow(caught);
    if (error.status === 400 && error.errors?.paymentMethod) {
      return {
        ok: false,
        errors: { paymentMethod: error.errors.paymentMethod },
        stale: false,
      };
    }
    const message =
      error.status === 400 && error.errors?.id
        ? error.errors.id
        : error.message;
    return { ok: false, errors: { general: message }, stale: isStale(error) };
  }
}

// Paid -> Refunded. Returns { ok: true, transaction } or { ok: false, error: "message", stale }.
// The backend allows this for an admin only: a staff request gets its 403 message here.
export async function refund(id) {
  try {
    const transaction = await transactionApiService.refundTransaction(id);
    return { ok: true, transaction };
  } catch (caught) {
    const error = apiErrorOrThrow(caught);
    const message =
      error.status === 400 && error.errors?.id
        ? error.errors.id
        : error.message;
    return { ok: false, error: message, stale: isStale(error) };
  }
}
