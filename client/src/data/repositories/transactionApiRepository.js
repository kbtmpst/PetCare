// DATA LAYER: the Transactions (payments) calls to the real backend (/api/transactions). No rules here, only the requests.
// This sits NEXT TO the old mock transactionRepository.js, which stays because the Dashboard and Analytics
// still use it. This file is for the Transactions page.
//
// A transaction from the backend looks like:
//   { id: 7, appointmentId: 19, serviceName: "Flea & Tick Care", amount: 450, paymentMethod: "",
//     status: "Pending", date: "2026-11-30", paidDate: "" }
// The id is a NUMBER. paymentMethod and paidDate are "" until the transaction is paid.
// It has NO pet name or owner name. The business layer adds those from the appointments, pets and customers.
//
// The backend decides who may do what (this file does not check roles):
//   list                     admin and staff
//   mark as paid             admin and staff
//   refund                   admin only (staff get 403)
// A repeated or out-of-date action is answered with 409 (for example paying a transaction that is already Paid).
// The paid date is set by the server. It is never sent from here.
//
// There is no getTransactionById (the loaded list already holds everything the details window shows),
// and no create or delete: a transaction is created by the backend when an appointment is completed, and is never deleted.
import { request } from "../api/apiClient.js";

// Reads all transactions (newest first, as the backend sends them).
export async function getTransactions() {
  const answer = await request("GET", "/transactions");
  return answer.data;
}

// Marks a Pending transaction as Paid. Sends exactly { paymentMethod } ("Cash", "GCash" or "Card"). Returns the transaction.
export async function markTransactionPaid(id, paymentMethod) {
  const answer = await request(
    "PATCH",
    `/transactions/${encodeURIComponent(id)}/pay`,
    { body: { paymentMethod } },
  );
  return answer.data;
}

// Refunds a Paid transaction. Sends no body. Returns the transaction.
export async function refundTransaction(id) {
  const answer = await request(
    "PATCH",
    `/transactions/${encodeURIComponent(id)}/refund`,
  );
  return answer.data;
}
