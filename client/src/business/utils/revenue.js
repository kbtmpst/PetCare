// BUSINESS LAYER (shared rules): what counts as REVENUE.
// The Dashboard and the Analytics page both use these functions, so there is only ONE definition of revenue.
//
//   Revenue = the amount of transactions whose status is "Paid".
//     - "Pending" is not revenue yet (nothing was paid).
//     - "Refunded" is not revenue (the money was given back).
//   A Paid transaction is counted on the day it was paid (paidDate), not on the day of the appointment.
//
// Revenue is never taken from appointment prices, and an appointment is never added to a transaction:
// appointments are counted from appointments, money is counted from transactions.
// Dates are text like "2026-11-25" ("YYYY-MM-DD"), so they can be compared as text.

// Money with cents can pick up tiny errors when added (0.1 + 0.2 = 0.30000000000000004). Round to 2 decimals.
export function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

// Does this transaction count as revenue?
export function isRevenue(transaction) {
  return transaction.status === "Paid";
}

// Only the transactions that count as revenue.
export function getRevenueTransactions(transactions) {
  return transactions.filter(isRevenue);
}

// The revenue transactions that were paid from "start" up to and including "end".
export function getRevenueBetween(transactions, start, end) {
  return getRevenueTransactions(transactions).filter(
    (transaction) =>
      transaction.paidDate >= start && transaction.paidDate <= end,
  );
}

// The total of any list of transactions (rounded to 2 decimals). Use it on a list that is already only revenue.
export function sumAmounts(transactions) {
  return roundMoney(
    transactions.reduce((sum, transaction) => sum + transaction.amount, 0),
  );
}

// Total revenue of a list of transactions (Paid only).
export function sumRevenue(transactions) {
  return sumAmounts(getRevenueTransactions(transactions));
}

// Revenue paid on one day, for example today.
export function revenueOnDate(transactions, date) {
  return sumAmounts(getRevenueBetween(transactions, date, date));
}
