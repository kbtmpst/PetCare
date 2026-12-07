// ROUTES (wiring): plugs the real Express router, login check, role check and Transactions controller into
// the rules in createTransactionRoutes.js. routes/index.js mounts this at /api/transactions.
import { Router } from "express";
import * as controller from "../controllers/transactionController.js";
import { authenticate } from "../middleware/authenticate.js";
import { requireRole } from "../middleware/requireRole.js";
import { createTransactionRoutes } from "./createTransactionRoutes.js";

export default createTransactionRoutes({
  router: Router(),
  authenticate,
  requireRole,
  controller,
});
