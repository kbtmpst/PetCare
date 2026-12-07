// ROUTES (logic): the Transactions endpoints AND who may use them.
// The things it needs (the router, the login check, the role check and the controller) are handed in,
// so the tests can use fakes. transactionRoutes.js plugs in the real ones.
//
// Who may do what:
//   - everyone must be logged in (a valid token), otherwise 401
//   - admin and staff may list, view and mark a transaction as paid
//   - only admin may refund
//   - customers (and any other role) get 403 everywhere
// The transaction service checks the same rules again (a second lock), so the rules do not depend on this file alone.
//
// Order of checks for every request:  logged in? (401)  ->  allowed role? (403)  ->  the controller,
// which runs the validation and business rules (400, 404, 409).
// There is no POST, PUT or DELETE: a transaction is created only when an appointment is completed, and is never deleted.
const STAFF_ROLES = ["admin", "staff"];
const REFUND_ROLES = ["admin"];

// deps = { router, authenticate, requireRole, controller }
export function createTransactionRoutes({
  router,
  authenticate,
  requireRole,
  controller,
}) {
  const adminOrStaff = requireRole(...STAFF_ROLES);
  const adminOnly = requireRole(...REFUND_ROLES);

  // Runs first for EVERY request to /api/transactions/...: no valid login, no entry.
  router.use(authenticate);

  router.get("/", adminOrStaff, controller.listTransactions); // GET   /api/transactions
  router.get("/:id", adminOrStaff, controller.getTransaction); // GET   /api/transactions/:id
  router.patch("/:id/pay", adminOrStaff, controller.markTransactionPaid); // PATCH /api/transactions/:id/pay
  router.patch("/:id/refund", adminOnly, controller.refundTransaction); // PATCH /api/transactions/:id/refund

  return router;
}
