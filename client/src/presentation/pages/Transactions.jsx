import { useEffect, useRef, useState } from "react";
import { Clock, Receipt, Undo2, Wallet } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import StatCard from "../components/ui/StatCard.jsx";
import Button from "../components/ui/Button.jsx";
import ConfirmDialog from "../components/ui/ConfirmDialog.jsx";
import MessageDialog from "../components/ui/MessageDialog.jsx";
import NoticeBanner from "../components/ui/NoticeBanner.jsx";
import TransactionFilters from "../components/transactions/TransactionFilters.jsx";
import TransactionTable from "../components/transactions/TransactionTable.jsx";
import TransactionDetailsModal from "../components/transactions/TransactionDetailsModal.jsx";
import MarkPaidModal from "../components/transactions/MarkPaidModal.jsx";
import {
  PAYMENT_METHODS,
  TRANSACTION_STATUSES,
  canRefund,
  filterTransactions,
  getTransactionList,
  getTransactionSummary,
  markPaid,
  refund,
} from "../../business/services/transactionPageService.js";
import { formatCurrency, pluralize } from "../../business/utils/format.js";

const NO_FILTERS = { search: "", status: "", date: "" };
const SAVE_FAILED_MESSAGE =
  "Something went wrong while saving. Please try again.";
// After a payment change finishes, further pay / refund clicks are still ignored for this long. A fast double click can
// land on the NEXT button (after "Mark as paid" is done, the same spot shows "Refund"), and that second click must not
// refund a payment that was only just made. A short pause is long enough for a double click and short enough to not be noticed.
const ACTION_COOLDOWN_MS = 600;

// This page is for admin and staff (App.jsx guards it). Staff can view and mark as paid; only an admin can refund.
// The backend still checks every request, and the buttons shown depend on the logged-in role (see canRefund).
export default function Transactions() {
  const { user } = useAuth();

  // ---- STATE: everything this page needs to remember --------------------------------------------
  const [transactions, setTransactions] = useState([]); // the full list from the business layer
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [filters, setFilters] = useState(NO_FILTERS);

  const [selectedId, setSelectedId] = useState(null); // which transaction's details are open
  const [payTarget, setPayTarget] = useState(null); // which pending transaction is being marked as paid
  const [refundTarget, setRefundTarget] = useState(null); // which transaction we are asking to refund
  const [blockedMessage, setBlockedMessage] = useState(null); // { title, text } when an action is not allowed
  const [notice, setNotice] = useState(null); // { type: "success" | "error", text } message banner
  // Set when a change WAS saved but the list could not be read again: { savedText, retryFailed }.
  // It stays on the screen (with a Retry button) until the list has been loaded again.
  const [refreshProblem, setRefreshProblem] = useState(null);
  const [retryingRefresh, setRetryingRefresh] = useState(false); // true while "Retry" is loading the list
  // The "one payment change at a time" lock. It is a ref, NOT state: a ref changes immediately, while a state value
  // only changes on the next render, so two very fast clicks could both still see "not busy".
  const actionLock = useRef(false);

  // ---- Load data when the page opens (and again when "Try again" is clicked) --------------------
  async function loadTransactions() {
    setLoading(true);
    setLoadError("");
    try {
      setTransactions(await getTransactionList());
    } catch (error) {
      // The messages of ApiError are written for users ("Cannot reach the server..."). Anything else is generic.
      setLoadError(
        error?.name === "ApiError"
          ? error.message
          : "Could not load transactions. Please try again.",
      );
    }
    setLoading(false);
  }

  useEffect(() => {
    loadTransactions();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Helpers ----------------------------------------------------------------------------------

  // After every change we read the list again. If only that refresh fails, the change itself WAS saved.
  // The page says so and offers a Retry button (see retryRefresh below) instead of reporting a failed save.
  async function refreshAfterChange(successText) {
    try {
      setTransactions(await getTransactionList());
      setRefreshProblem(null);
      setNotice({ type: "success", text: successText });
    } catch {
      setNotice(null);
      setRefreshProblem({ savedText: successText, retryFailed: false });
    }
  }

  // The Retry button: reads the transaction list again. If it works, the list is updated and the warning goes away.
  // If it fails again, the warning stays (with an extra sentence) so the user can try once more.
  async function retryRefresh() {
    if (retryingRefresh) return; // ignore a second click while the first retry is still running
    setRetryingRefresh(true);
    try {
      const freshList = await getTransactionList();
      setTransactions(freshList);
      setNotice({
        type: "success",
        text: `${refreshProblem.savedText} The transaction list is now up to date.`,
      });
      setRefreshProblem(null);
    } catch {
      setRefreshProblem((current) => ({ ...current, retryFailed: true }));
    }
    setRetryingRefresh(false);
  }

  // Reads the list again after the backend refused a change because the page was out of date (404 or 409).
  // If that refresh fails too, nothing else happens: the message that was already shown stays.
  async function reloadQuietly() {
    try {
      setTransactions(await getTransactionList());
      setRefreshProblem(null);
    } catch {
      // keep what is on the screen
    }
  }

  function openMarkPaid(transaction) {
    setSelectedId(null); // close the details window if it was open
    setPayTarget(transaction);
  }

  // Step 1 of refunding: only an admin can start it, and only for a Paid transaction. Then ask to confirm.
  function askToRefund(transaction) {
    setSelectedId(null); // close the details window if it was open
    if (!canRefund(transaction.status, user.role)) return; // the button is not shown in this case; this is a second lock
    setRefundTarget(transaction);
  }

  // ---- Actions: the page asks the business layer to do the work, then shows the result ----------

  // Runs ONE payment change at a time. A second click (a double click, or another button) while one is still being
  // sent is ignored. The lock is also kept for a moment after the change has finished (ACTION_COOLDOWN_MS).
  // An ignored call answers { ok: false, ignored: true }.
  async function runLocked(send) {
    if (actionLock.current) return { ok: false, ignored: true };
    actionLock.current = true;
    try {
      return await send();
    } finally {
      setTimeout(() => {
        actionLock.current = false;
      }, ACTION_COOLDOWN_MS);
    }
  }

  // Called by the "Mark as Paid" form. Returns the result so the form can show error messages.
  async function handleMarkPaid(form) {
    const target = payTarget;
    return runLocked(async () => {
      let result;
      try {
        result = await markPaid(target.id, form.paymentMethod);
      } catch {
        return { ok: false, errors: { general: SAVE_FAILED_MESSAGE } };
      }

      if (result.ok) {
        await refreshAfterChange(
          `Transaction ${result.transaction.id} was marked as paid (${result.transaction.paymentMethod}).`,
        );
        setPayTarget(null);
      } else if (result.stale) {
        // The transaction was changed or removed since this page loaded: close the form, show why, show the real list.
        setPayTarget(null);
        setNotice({ type: "error", text: result.errors.general });
        await reloadQuietly();
      }
      return result; // any other refusal goes back to the form, which stays open
    });
  }

  // Step 2 of refunding: the user confirmed.
  async function handleConfirmRefund() {
    if (actionLock.current) return; // a change is already being sent (or has only just finished)
    const target = refundTarget;
    setRefundTarget(null);
    if (!canRefund(target.status, user.role)) return;

    await runLocked(async () => {
      let result;
      try {
        result = await refund(target.id);
      } catch {
        result = { ok: false, error: SAVE_FAILED_MESSAGE };
      }

      if (result.ok) {
        await refreshAfterChange(
          `Transaction ${target.id} was refunded (${formatCurrency(target.amount)}).`,
        );
      } else {
        setBlockedMessage({ title: "Cannot refund", text: result.error });
        if (result.stale) await reloadQuietly();
      }
    });
  }

  // ---- Loading and error screens ----------------------------------------------------------------
  if (loading)
    return <p className="text-sm text-muted">Loading transactions...</p>;
  if (loadError) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-red-700" role="alert">
          {loadError}
        </p>
        <Button variant="secondary" onClick={loadTransactions}>
          Try again
        </Button>
      </div>
    );
  }

  // ---- Values worked out from state on every render ---------------------------------------------
  const summary = getTransactionSummary(transactions);
  const visibleTransactions = filterTransactions(transactions, filters);
  const hasFilters =
    filters.search !== "" || filters.status !== "" || filters.date !== "";
  const selectedTransaction = transactions.find(
    (transaction) => transaction.id === selectedId,
  );

  const emptyMessage =
    transactions.length === 0
      ? "No transactions yet. A transaction is created when an appointment is completed."
      : "No transactions match your search or filters.";

  return (
    <>
      <PageHeader
        title="Transactions"
        subtitle="Track payments for completed grooming appointments."
      />

      <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />

      {refreshProblem && (
        <div
          role="status"
          className="mb-4 flex flex-col gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            {refreshProblem.savedText} The change was saved successfully, but
            the transaction list could not be refreshed, so what you see may be
            out of date.
            {refreshProblem.retryFailed &&
              " The list still could not be loaded. Please check your connection and try again."}
          </p>
          <Button
            variant="secondary"
            onClick={retryRefresh}
            disabled={retryingRefresh}
            className="shrink-0"
          >
            {retryingRefresh ? "Retrying..." : "Retry"}
          </Button>
        </div>
      )}

      {/* Summary cards: 2 columns on phones, tablets and laptops, 4 columns on desktop. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          icon={Wallet}
          label="Total Revenue"
          value={formatCurrency(summary.totalRevenue)}
          hint="From paid transactions"
        />
        <StatCard
          icon={Receipt}
          label="Total Transactions"
          value={summary.totalTransactions}
          hint="All payment records"
        />
        <StatCard
          icon={Clock}
          label="Pending Payments"
          value={summary.pendingCount}
          hint={`${formatCurrency(summary.pendingAmount)} waiting to be paid`}
        />
        <StatCard
          icon={Undo2}
          label="Refunded Amount"
          value={formatCurrency(summary.refundedAmount)}
          hint={pluralize(summary.refundedCount, "refund")}
        />
      </div>

      <div className="mt-4 space-y-4 sm:mt-6">
        <TransactionFilters
          filters={filters}
          statuses={TRANSACTION_STATUSES}
          hasFilters={hasFilters}
          onChange={setFilters}
          onReset={() => setFilters(NO_FILTERS)}
        />

        <p className="text-sm text-muted">
          Showing {visibleTransactions.length} of {transactions.length}{" "}
          transactions
        </p>

        <TransactionTable
          transactions={visibleTransactions}
          emptyMessage={emptyMessage}
          role={user.role}
          onView={(transaction) => setSelectedId(transaction.id)}
          onMarkPaid={openMarkPaid}
          onRefund={askToRefund}
        />
      </div>

      {/* Pop-ups. Each one is only on the screen while its state says it should be. */}
      {selectedTransaction && (
        <TransactionDetailsModal
          transaction={selectedTransaction}
          role={user.role}
          onClose={() => setSelectedId(null)}
          onMarkPaid={openMarkPaid}
          onRefund={askToRefund}
        />
      )}

      {payTarget && (
        <MarkPaidModal
          transaction={payTarget}
          methods={PAYMENT_METHODS}
          onSave={handleMarkPaid}
          onClose={() => setPayTarget(null)}
        />
      )}

      {refundTarget && (
        <ConfirmDialog
          title="Refund transaction?"
          message={`Refund ${formatCurrency(refundTarget.amount)} for ${refundTarget.pet} (Transaction ${refundTarget.id})? This cannot be undone.`}
          confirmLabel="Refund"
          cancelLabel="Keep Payment"
          onConfirm={handleConfirmRefund}
          onCancel={() => setRefundTarget(null)}
        />
      )}

      {blockedMessage && (
        <MessageDialog
          title={blockedMessage.title}
          message={blockedMessage.text}
          onClose={() => setBlockedMessage(null)}
        />
      )}
    </>
  );
}
