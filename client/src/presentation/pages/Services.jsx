import { useEffect, useState } from "react";
import { Ban, ClipboardCheck, Plus, Scissors, Wallet } from "lucide-react";
import PageHeader from "../components/ui/PageHeader.jsx";
import StatCard from "../components/ui/StatCard.jsx";
import Button from "../components/ui/Button.jsx";
import ConfirmDialog from "../components/ui/ConfirmDialog.jsx";
import NoticeBanner from "../components/ui/NoticeBanner.jsx";
import ServiceFilters from "../components/services/ServiceFilters.jsx";
import ServiceTable from "../components/services/ServiceTable.jsx";
import ServiceFormModal from "../components/services/ServiceFormModal.jsx";
import ServiceDetailsModal from "../components/services/ServiceDetailsModal.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import {
  SERVICE_STATUS_FILTERS,
  canManageServices,
  createService,
  filterServices,
  getServiceList,
  getServiceSummary,
  setServiceStatus,
  updateService,
} from "../../business/services/serviceApiService.js";
import { SERVICE_STATUSES } from "../../business/validators/serviceValidator.js";
import { formatCurrency } from "../../business/utils/format.js";

const NO_FILTERS = { search: "", status: "" };
const SAVE_FAILED_MESSAGE =
  "Something went wrong while saving. Please try again.";

export default function Services() {
  // ---- Who is looking at the page? Only the admin may change services; staff can only look. -----
  const { user } = useAuth();
  const role = user?.role;
  const canManage = canManageServices(role);

  // ---- STATE: everything this page needs to remember --------------------------------------------
  const [services, setServices] = useState([]); // the full list from the business layer
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [filters, setFilters] = useState(NO_FILTERS);

  const [showForm, setShowForm] = useState(false); // is the add/edit form open?
  const [editingService, setEditingService] = useState(null); // null = adding a new service
  const [selectedId, setSelectedId] = useState(null); // which service's details are open
  const [statusTarget, setStatusTarget] = useState(null); // which service we are asking to make inactive
  const [changingStatus, setChangingStatus] = useState(false); // true while an on/off change is being sent
  const [notice, setNotice] = useState(null); // { type: "success" | "error", text } message banner

  // ---- Load data when the page opens (and again when "Try again" is clicked) --------------------
  function loadServices() {
    setLoading(true);
    setLoadError("");
    getServiceList()
      .then(setServices)
      .catch((error) => {
        // The messages of ApiError are written for users ("Cannot reach the server..."). Anything else is generic.
        setLoadError(
          error?.name === "ApiError"
            ? error.message
            : "Could not load services. Please try again.",
        );
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    loadServices();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Helpers ----------------------------------------------------------------------------------

  // After every change we read the list again, so the appointment counts and the summary cards stay correct.
  // If only that refresh fails, the change itself was saved, and the message says so.
  async function refreshAfterChange(successText) {
    try {
      setServices(await getServiceList());
      setNotice({ type: "success", text: successText });
    } catch {
      setNotice({
        type: "error",
        text: `${successText} However, the list could not be refreshed. Please reload the page.`,
      });
    }
  }

  function openNewForm() {
    setEditingService(null);
    setShowForm(true);
  }

  function openEditForm(service) {
    setSelectedId(null); // close the details window if it was open
    setEditingService(service);
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingService(null);
  }

  // ---- Actions: the page asks the business layer to do the work, then shows the result ----------

  // Called by the form. Returns the result so the form can show error messages.
  async function handleSave(form) {
    const isEditing = Boolean(editingService);

    let result;
    try {
      result = isEditing
        ? await updateService(editingService.id, form, role)
        : await createService(form, role);
    } catch {
      return { ok: false, errors: { general: SAVE_FAILED_MESSAGE } };
    }
    if (!result.ok) return result;

    await refreshAfterChange(
      `Service "${result.service.name}" ${isEditing ? "updated" : "added"}.`,
    );
    closeForm();
    return result;
  }

  // Making a service inactive asks "are you sure?" first. Making it active again just does it.
  function askToChangeStatus(service) {
    setSelectedId(null); // close the details window if it was open
    if (service.active) {
      setStatusTarget(service);
    } else {
      changeStatus(service);
    }
  }

  async function changeStatus(service) {
    if (changingStatus) return; // ignore a second click while the first change is still being sent
    setStatusTarget(null);
    setChangingStatus(true);

    const newStatus = service.active ? "Inactive" : "Active";
    let result;
    try {
      result = await setServiceStatus(service.id, newStatus, role);
    } catch {
      result = { ok: false, errors: { general: SAVE_FAILED_MESSAGE } };
    }

    if (result.ok) {
      await refreshAfterChange(
        `Service "${service.name}" is now ${newStatus.toLowerCase()}.`,
      );
    } else {
      setNotice({
        type: "error",
        text:
          result.errors.general ||
          result.errors.status ||
          "The status could not be changed.",
      });
    }
    setChangingStatus(false);
  }

  // ---- Loading and error screens ----------------------------------------------------------------
  if (loading) return <p className="text-sm text-muted">Loading services...</p>;
  if (loadError) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-red-700" role="alert">
          {loadError}
        </p>
        <Button variant="secondary" onClick={loadServices}>
          Try again
        </Button>
      </div>
    );
  }

  // ---- Values worked out from state on every render ---------------------------------------------
  const summary = getServiceSummary(services);
  const visibleServices = filterServices(services, filters);
  const hasFilters = filters.search !== "" || filters.status !== "";
  const selectedService = services.find((service) => service.id === selectedId);

  let emptyMessage = "No services match your search or filters.";
  if (services.length === 0) {
    emptyMessage = canManage
      ? "No services yet. Click “Add Service” to create the first one."
      : "No services have been added yet.";
  }

  return (
    <>
      <PageHeader
        title="Services"
        subtitle={
          canManage
            ? "Manage the grooming services you offer, with their prices and durations."
            : "The grooming services offered, with their prices and durations (view only)."
        }
      >
        {canManage && (
          <Button onClick={openNewForm} className="w-full sm:w-auto">
            <Plus size={18} />
            Add Service
          </Button>
        )}
      </PageHeader>

      <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Summary cards: 2 columns on phones, tablets and laptops, 4 columns on desktop. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          icon={Scissors}
          label="Total Services"
          value={summary.total}
          hint="All services"
        />
        <StatCard
          icon={ClipboardCheck}
          label="Active"
          value={summary.active}
          hint="Can be booked"
        />
        <StatCard
          icon={Ban}
          label="Inactive"
          value={summary.inactive}
          hint="Not offered right now"
        />
        <StatCard
          icon={Wallet}
          label="Average Price"
          value={formatCurrency(summary.averagePrice)}
          hint="Across all services"
        />
      </div>

      <div className="mt-4 space-y-4 sm:mt-6">
        <ServiceFilters
          filters={filters}
          statusOptions={SERVICE_STATUS_FILTERS}
          hasFilters={hasFilters}
          onChange={setFilters}
          onReset={() => setFilters(NO_FILTERS)}
        />

        <p className="text-sm text-muted">
          Showing {visibleServices.length} of {services.length} services
        </p>

        <ServiceTable
          services={visibleServices}
          emptyMessage={emptyMessage}
          canManage={canManage}
          onView={(service) => setSelectedId(service.id)}
          onEdit={openEditForm}
          onToggleStatus={askToChangeStatus}
        />
      </div>

      {/* Pop-ups. Each one is only on the screen while its state says it should be. */}
      {canManage && showForm && (
        <ServiceFormModal
          service={editingService}
          statuses={SERVICE_STATUSES}
          onSave={handleSave}
          onClose={closeForm}
        />
      )}

      {selectedService && (
        <ServiceDetailsModal
          service={selectedService}
          canManage={canManage}
          onClose={() => setSelectedId(null)}
          onEdit={openEditForm}
          onToggleStatus={askToChangeStatus}
        />
      )}

      {canManage && statusTarget && (
        <ConfirmDialog
          title="Make service inactive?"
          message={`"${statusTarget.name}" will no longer appear when booking a new appointment. You can make it active again at any time.`}
          confirmLabel="Make Inactive"
          cancelLabel="Keep Active"
          onConfirm={() => changeStatus(statusTarget)}
          onCancel={() => setStatusTarget(null)}
        />
      )}
    </>
  );
}
