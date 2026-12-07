// CONTROLLER (wiring): plugs the REAL transaction business functions into the controller logic in
// createTransactionController.js. The routes (transactionRoutes.js) import this file.
import * as transactionService from "../business/services/transactionService.js";
import { createTransactionController } from "./createTransactionController.js";

export const {
  listTransactions,
  getTransaction,
  markTransactionPaid,
  refundTransaction,
} = createTransactionController({ service: transactionService });
