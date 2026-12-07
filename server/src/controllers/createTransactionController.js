// CONTROLLER (logic): handles the HTTP side of the Transactions API.
// It reads the request, calls the business layer, and turns the result into an HTTP response.
// It contains no validation rules, no permission rules and no SQL: the business layer (the transaction service) decides all of that.
// The business service is handed in, so the tests can use a fake (no MySQL).
// transactionController.js plugs in the real one.
import { asyncHandler } from "../middleware/asyncHandler.js";

// Which HTTP status code each kind of failure uses.
const FAILURE_STATUS = {
  validation: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
};

// Who is making the request. It comes ONLY from req.user, which the authenticate middleware filled in from the
// database. It never comes from the request body, query or URL, so a caller cannot pretend to be someone else.
function actorFrom(req) {
  return { role: req.user.role, customerId: req.user.customerId ?? null };
}

// Sends { status: "error", message, errors? } for a failed result.
function sendFailure(res, result) {
  const httpStatus = FAILURE_STATUS[result.type];
  // A failure type nobody planned for is a bug. Stop loudly (the error handler answers 500 with a general message)
  // instead of sending a strange status code.
  if (httpStatus === undefined)
    throw new Error(`Unknown transaction failure type: ${result.type}`);
  res.status(httpStatus).json({
    status: "error",
    message: result.message,
    errors: result.errors, // left out of the JSON when undefined
  });
}

// deps = { service } with getTransactionList, getTransaction, markTransactionPaid, refundTransaction
export function createTransactionController({ service }) {
  // Every handler first makes sure there is a logged-in user. The routes already guarantee this (authenticate runs first),
  // so this is a second lock on the same door, and it never reaches the business layer without an actor.
  // If the service throws (for example a database error), asyncHandler passes it to the error handler, which answers
  // a general 500 message. Nothing about the error is sent to the client.
  function withActor(handler) {
    return asyncHandler(async (req, res) => {
      if (!req.user) {
        return res
          .status(401)
          .json({
            status: "error",
            message: "Authentication required. Please log in.",
          });
      }
      return handler(req, res, actorFrom(req));
    });
  }

  // GET /api/transactions
  const listTransactions = withActor(async (req, res, actor) => {
    const result = await service.getTransactionList(actor);
    if (!result.ok) return sendFailure(res, result);
    res.json({
      status: "ok",
      count: result.transactions.length,
      data: result.transactions,
    });
  });

  // GET /api/transactions/:id
  const getTransaction = withActor(async (req, res, actor) => {
    const result = await service.getTransaction(req.params.id, actor);
    if (!result.ok) return sendFailure(res, result);
    res.json({ status: "ok", data: result.transaction });
  });

  // PATCH /api/transactions/:id/pay   body: { paymentMethod }
  // A missing body is passed on as it is: the service answers a clean 400 ("Payment method is required.").
  const markTransactionPaid = withActor(async (req, res, actor) => {
    const result = await service.markTransactionPaid(
      req.params.id,
      req.body,
      actor,
    );
    if (!result.ok) return sendFailure(res, result);
    res.json({ status: "ok", data: result.transaction });
  });

  // PATCH /api/transactions/:id/refund   (no body)
  const refundTransaction = withActor(async (req, res, actor) => {
    const result = await service.refundTransaction(req.params.id, actor);
    if (!result.ok) return sendFailure(res, result);
    res.json({ status: "ok", data: result.transaction });
  });

  return {
    listTransactions,
    getTransaction,
    markTransactionPaid,
    refundTransaction,
  };
}
