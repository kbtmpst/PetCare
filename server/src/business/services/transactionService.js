// BUSINESS LAYER (wiring): connects the transaction logic to the REAL database repository.
// The logic itself is in createTransactionService.js. The controller (a later batch) will import these functions.
// The repository functions take the database as their first argument; here it is the shared connection pool.
import { pool } from "../../data/database/pool.js";
import * as transactionRepository from "../../data/repositories/transactionRepository.js";
import { createTransactionService } from "./createTransactionService.js";

const transactionService = createTransactionService({
  transactions: {
    getTransactions: () => transactionRepository.getTransactions(pool),
    getTransactionById: (id) =>
      transactionRepository.getTransactionById(pool, id),
    markTransactionPaid: (id, paymentMethod) =>
      transactionRepository.markTransactionPaid(pool, id, paymentMethod),
    refundTransaction: (id) =>
      transactionRepository.refundTransaction(pool, id),
  },
});

export const getTransactionList = transactionService.getTransactionList;
export const getTransaction = transactionService.getTransaction;
export const markTransactionPaid = transactionService.markTransactionPaid;
export const refundTransaction = transactionService.refundTransaction;
