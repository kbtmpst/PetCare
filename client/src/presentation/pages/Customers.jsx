import { useEffect, useState } from "react";
import { PawPrint, Plus, UserCheck, UserPlus, Users } from "lucide-react";
import PageHeader from "../components/ui/PageHeader.jsx";
import StatCard from "../components/ui/StatCard.jsx";
import Button from "../components/ui/Button.jsx";
import NoticeBanner from "../components/ui/NoticeBanner.jsx";
import CustomerFilters from "../components/customers/CustomerFilters.jsx";
import CustomerTable from "../components/customers/CustomerTable.jsx";
import CustomerFormModal from "../components/customers/CustomerFormModal.jsx";
import CustomerDetailsModal from "../components/customers/CustomerDetailsModal.jsx";
import {
  CUSTOMER_SORT_OPTIONS,
  createCustomer,
  filterCustomers,
  getCustomerList,
  getCustomerSummary,
  sortCustomers,
  updateCustomer,
} from "../../business/services/customerApiService.js";

const NO_FILTERS = { search: "", sort: "name" };
const SAVE_FAILED_MESSAGE =
  "Something went wrong while saving. Please try again.";

// This page is only reachable by admin and staff (App.jsx guards it). The backend still checks every request.
export default function Customers() {
  // ---- STATE: everything this page needs to remember --------------------------------------------
  const [customers, setCustomers] = useState([]); // the full list from the business layer
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [filters, setFilters] = useState(NO_FILTERS);

  const [showForm, setShowForm] = useState(false); // is the add/edit form open?
  const [editingCustomer, setEditingCustomer] = useState(null); // null = adding a new customer
  const [selectedId, setSelectedId] = useState(null); // which customer's details are open
  const [notice, setNotice] = useState(null); // { type: "success" | "error", text } message banner
  // Set when a change WAS saved but the list could not be read again: { savedText, retryFailed }.
  // It stays on the screen (with a Retry button) until the list has been loaded again.
  const [refreshProblem, setRefreshProblem] = useState(null);
  const [retryingRefresh, setRetryingRefresh] = useState(false); // true while "Retry" is loading the list

  // ---- Load data when the page opens (and again when "Try again" is clicked) --------------------
  function loadCustomers() {
    setLoading(true);
    setLoadError("");
    getCustomerList()
      .then(setCustomers)
      .catch((error) => {
        // The messages of ApiError are written for users ("Cannot reach the server..."). Anything else is generic.
        setLoadError(
          error?.name === "ApiError"
            ? error.message
            : "Could not load customers. Please try again.",
        );
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    loadCustomers();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Helpers ----------------------------------------------------------------------------------

  // After every change we read the list again, so the pet counts and the summary cards stay correct.
  // If only that refresh fails, the change itself WAS saved. The page says so and offers a Retry button
  // (see retryRefresh below) instead of reporting a failed save.
  async function refreshAfterChange(successText) {
    try {
      setCustomers(await getCustomerList());
      setRefreshProblem(null);
      setNotice({ type: "success", text: successText });
    } catch {
      setNotice(null);
      setRefreshProblem({ savedText: successText, retryFailed: false });
    }
  }

  // The Retry button: reads the customer list again. If it works, the list is updated and the warning goes away.
  // If it fails again, the warning stays (with an extra sentence) so the user can try once more.
  async function retryRefresh() {
    if (retryingRefresh) return; // ignore a second click while the first retry is still running
    setRetryingRefresh(true);
    try {
      const freshList = await getCustomerList();
      setCustomers(freshList);
      setNotice({
        type: "success",
        text: `${refreshProblem.savedText} The customer list is now up to date.`,
      });
      setRefreshProblem(null);
    } catch {
      setRefreshProblem((current) => ({ ...current, retryFailed: true }));
    }
    setRetryingRefresh(false);
  }

  function openNewForm() {
    setEditingCustomer(null);
    setShowForm(true);
  }

  function openEditForm(customer) {
    setSelectedId(null); // close the details window if it was open
    setEditingCustomer(customer);
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingCustomer(null);
  }

  // ---- Actions: the page asks the business layer to do the work, then shows the result ----------

  // Called by the form. Returns the result so the form can show error messages.
  async function handleSave(form) {
    const isEditing = Boolean(editingCustomer);

    let result;
    try {
      result = isEditing
        ? await updateCustomer(editingCustomer.id, form)
        : await createCustomer(form);
    } catch {
      return { ok: false, errors: { general: SAVE_FAILED_MESSAGE } };
    }
    if (!result.ok) return result;

    await refreshAfterChange(
      `Customer "${result.customer.fullName}" ${isEditing ? "updated" : "added"}.`,
    );
    closeForm();
    return result;
  }

  // ---- Loading and error screens ----------------------------------------------------------------
  if (loading)
    return <p className="text-sm text-muted">Loading customers...</p>;
  if (loadError) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-red-700" role="alert">
          {loadError}
        </p>
        <Button variant="secondary" onClick={loadCustomers}>
          Try again
        </Button>
      </div>
    );
  }

  // ---- Values worked out from state on every render ---------------------------------------------
  const summary = getCustomerSummary(customers);
  const visibleCustomers = sortCustomers(
    filterCustomers(customers, filters.search),
    filters.sort,
  );
  const hasFilters = filters.search !== "" || filters.sort !== NO_FILTERS.sort;
  const selectedCustomer = customers.find(
    (customer) => customer.id === selectedId,
  );

  const emptyMessage =
    customers.length === 0
      ? "No customers yet. Click “Add Customer” to register the first one."
      : "No customers match your search.";

  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="Manage pet owners and their contact information."
      >
        <Button onClick={openNewForm} className="w-full sm:w-auto">
          <Plus size={18} />
          Add Customer
        </Button>
      </PageHeader>

      <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* The change was saved, but the list could not be loaded again. This stays until Retry works. */}
      {refreshProblem && (
        <div
          role="status"
          className="mb-4 flex flex-col gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            {refreshProblem.savedText} The change was saved successfully, but
            the customer list could not be refreshed, so what you see may be out
            of date.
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
          icon={Users}
          label="Total Customers"
          value={summary.total}
          hint="All registered owners"
        />
        <StatCard
          icon={UserPlus}
          label="New This Month"
          value={summary.newThisMonth}
          hint="Registered this month"
        />
        <StatCard
          icon={UserCheck}
          label="Customers with Pets"
          value={summary.withPets}
          hint={`${summary.total - summary.withPets} without pets`}
        />
        <StatCard
          icon={PawPrint}
          label="Registered Pets"
          value={summary.totalPets}
          hint="Across all customers"
        />
      </div>

      <div className="mt-4 space-y-4 sm:mt-6">
        <CustomerFilters
          filters={filters}
          sortOptions={CUSTOMER_SORT_OPTIONS}
          hasFilters={hasFilters}
          onChange={setFilters}
          onReset={() => setFilters(NO_FILTERS)}
        />

        <p className="text-sm text-muted">
          Showing {visibleCustomers.length} of {customers.length} customers
        </p>

        <CustomerTable
          customers={visibleCustomers}
          emptyMessage={emptyMessage}
          onView={(customer) => setSelectedId(customer.id)}
          onEdit={openEditForm}
        />
      </div>

      {/* Pop-ups. Each one is only on the screen while its state says it should be. */}
      {showForm && (
        <CustomerFormModal
          customer={editingCustomer}
          onSave={handleSave}
          onClose={closeForm}
        />
      )}

      {selectedCustomer && (
        <CustomerDetailsModal
          customer={selectedCustomer}
          onClose={() => setSelectedId(null)}
          onEdit={openEditForm}
        />
      )}
    </>
  );
}
