import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  ClipboardCheck,
  Clock,
  Plus,
  Scissors,
} from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import StatCard from "../components/ui/StatCard.jsx";
import Button from "../components/ui/Button.jsx";
import ConfirmDialog from "../components/ui/ConfirmDialog.jsx";
import NoticeBanner from "../components/ui/NoticeBanner.jsx";
import AppointmentFilters from "../components/appointments/AppointmentFilters.jsx";
import AppointmentTable from "../components/appointments/AppointmentTable.jsx";
import AppointmentFormModal from "../components/appointments/AppointmentFormModal.jsx";
import AppointmentDetailsModal from "../components/appointments/AppointmentDetailsModal.jsx";
import {
  APPOINTMENT_STATUSES,
  cancelAppointment,
  changeAppointmentStatus,
  createAppointment,
  filterAppointments,
  getAppointmentList,
  getAppointmentSummary,
  getFormOptions,
  updateAppointment,
} from "../../business/services/appointmentApiService.js";
import { formatShortDate, formatTime } from "../../business/utils/format.js";

const NO_FILTERS = { search: "", status: "", date: "" };
const SAVE_FAILED_MESSAGE =
  "Something went wrong while saving. Please try again.";
// After a status change finishes, further status clicks are still ignored for this long. A fast double click can
// land on the NEXT button (after "Confirm" is done, the same spot shows "Start"), and that second click must not
// move the appointment one more step. A short pause is long enough for a double click and short enough to not be noticed.
const STATUS_COOLDOWN_MS = 600;

// This page is for admin and staff (App.jsx guards it). The backend still checks every request, and the buttons
// shown for each appointment depend on the logged-in role (see canEdit / canCancel / getNextStatusAction).
export default function Appointments() {
  // Who is asking. The business layer uses it to decide which appointments, pets and customers to load.
  const { user } = useAuth();
  const viewer = { role: user.role, customerId: user.customerId };

  // The header search box sends people here with /appointments?search=something
  const [searchParams] = useSearchParams();

  // ---- STATE: everything this page needs to remember --------------------------------------------
  const [appointments, setAppointments] = useState([]); // the full list from the business layer
  const [options, setOptions] = useState({ pets: [], services: [] }); // dropdown choices for the form
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [filters, setFilters] = useState({
    ...NO_FILTERS,
    search: searchParams.get("search") ?? "",
  });

  const [showForm, setShowForm] = useState(false); // is the add/edit form open?
  const [editingAppointment, setEditingAppointment] = useState(null); // null = adding a new one
  const [selectedId, setSelectedId] = useState(null); // which appointment's details are open
  const [cancelTarget, setCancelTarget] = useState(null); // which appointment we are asking to cancel
  const [notice, setNotice] = useState(null); // { type: "success" | "error", text } message banner
  // Set when a change WAS saved but the list could not be read again: { savedText, retryFailed }.
  // It stays on the screen (with a Retry button) until the list has been loaded again.
  const [refreshProblem, setRefreshProblem] = useState(null);
  const [retryingRefresh, setRetryingRefresh] = useState(false); // true while "Retry" is loading the list
  // The "one status change at a time" lock. It is a ref, NOT state: a ref changes immediately, while a state value
  // only changes on the next render, so two very fast clicks could both still see "not busy".
  const statusLock = useRef(false);

  // ---- Load data when the page opens (and again when "Try again" is clicked) --------------------
  async function loadAppointments() {
    setLoading(true);
    setLoadError("");
    try {
      const [list, formOptions] = await Promise.all([
        getAppointmentList(viewer),
        getFormOptions(viewer),
      ]);
      setAppointments(list);
      setOptions(formOptions);
    } catch (error) {
      // The messages of ApiError are written for users ("Cannot reach the server..."). Anything else is generic.
      setLoadError(
        error?.name === "ApiError"
          ? error.message
          : "Could not load appointments. Please try again.",
      );
    }
    setLoading(false);
  }

  useEffect(() => {
    loadAppointments();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // If the header search is used while we are already on this page, copy the new search into the filters.
  useEffect(() => {
    setFilters((current) => ({
      ...current,
      search: searchParams.get("search") ?? "",
    }));
  }, [searchParams]);

  // ---- Helpers ----------------------------------------------------------------------------------

  // After every change we read the list again. If only that refresh fails, the change itself WAS saved.
  // The page says so and offers a Retry button (see retryRefresh below) instead of reporting a failed save.
  async function refreshAfterChange(successText) {
    try {
      setAppointments(await getAppointmentList(viewer));
      setRefreshProblem(null);
      setNotice({ type: "success", text: successText });
    } catch {
      setNotice(null);
      setRefreshProblem({ savedText: successText, retryFailed: false });
    }
  }

  // The Retry button: reads the appointment list again. If it works, the list is updated and the warning goes away.
  // If it fails again, the warning stays (with an extra sentence) so the user can try once more.
  async function retryRefresh() {
    if (retryingRefresh) return; // ignore a second click while the first retry is still running
    setRetryingRefresh(true);
    try {
      const freshList = await getAppointmentList(viewer);
      setAppointments(freshList);
      setNotice({
        type: "success",
        text: `${refreshProblem.savedText} The appointment list is now up to date.`,
      });
      setRefreshProblem(null);
    } catch {
      setRefreshProblem((current) => ({ ...current, retryFailed: true }));
    }
    setRetryingRefresh(false);
  }

  // A status change or cancel that the backend refused (for example the page was out of date). The error is shown,
  // and the list is read again so the buttons and statuses are correct. If that refresh fails too, the error stays.
  async function showRefusedChange(message) {
    setNotice({ type: "error", text: message });
    try {
      setAppointments(await getAppointmentList(viewer));
      setRefreshProblem(null);
    } catch {
      // keep the error notice; the list stays as it was
    }
  }

  function openNewForm() {
    setEditingAppointment(null);
    setShowForm(true);
  }

  function openEditForm(appointment) {
    setSelectedId(null); // close the details window if it was open
    setEditingAppointment(appointment);
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingAppointment(null);
  }

  function askToCancel(appointment) {
    setSelectedId(null); // close the details window if it was open
    setCancelTarget(appointment);
  }

  // ---- Actions: the page asks the business layer to do the work, then shows the result ----------

  // Called by the form. Returns the result so the form can show error messages.
  async function handleSave(form) {
    const isEditing = Boolean(editingAppointment);

    let result;
    try {
      result = isEditing
        ? await updateAppointment(editingAppointment.id, form)
        : await createAppointment(form);
    } catch {
      return { ok: false, errors: { general: SAVE_FAILED_MESSAGE } };
    }
    if (!result.ok) return result;

    await refreshAfterChange(
      `Appointment ${result.appointment.id} ${isEditing ? "updated" : "created"}.`,
    );
    closeForm();
    return result;
  }

  // Sends a status change or a cancel and shows the result. Only ONE of these can run at a time: a second click
  // (a double click, or another button) while one is still being sent is ignored. The lock is also kept for a
  // moment after the change has finished (STATUS_COOLDOWN_MS), so a double click can never advance the same
  // appointment two steps (for example Pending -> Confirmed -> In Progress).
  async function runStatusChange(send, successText) {
    if (statusLock.current) return;
    statusLock.current = true;
    try {
      let result;
      try {
        result = await send();
      } catch {
        result = { ok: false, error: SAVE_FAILED_MESSAGE };
      }
      if (result.ok) await refreshAfterChange(successText);
      else await showRefusedChange(result.error);
    } finally {
      setTimeout(() => {
        statusLock.current = false;
      }, STATUS_COOLDOWN_MS);
    }
  }

  async function handleStatusChange(appointment, newStatus) {
    await runStatusChange(
      () => changeAppointmentStatus(appointment.id, newStatus),
      `Appointment ${appointment.id} is now ${newStatus}.`,
    );
  }

  async function handleConfirmCancel() {
    if (statusLock.current) return; // a change is already being sent (or has only just finished)
    const target = cancelTarget;
    setCancelTarget(null);

    await runStatusChange(
      () => cancelAppointment(target.id),
      `Appointment ${target.id} was cancelled.`,
    );
  }

  // ---- Loading and error screens ----------------------------------------------------------------
  if (loading)
    return <p className="text-sm text-muted">Loading appointments...</p>;
  if (loadError) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-red-700" role="alert">
          {loadError}
        </p>
        <Button variant="secondary" onClick={loadAppointments}>
          Try again
        </Button>
      </div>
    );
  }

  // ---- Values worked out from state on every render ---------------------------------------------
  const summary = getAppointmentSummary(appointments);
  const visibleAppointments = filterAppointments(appointments, filters);
  const hasFilters =
    filters.search !== "" || filters.status !== "" || filters.date !== "";
  const selectedAppointment = appointments.find(
    (appointment) => appointment.id === selectedId,
  );

  const emptyMessage =
    appointments.length === 0
      ? "No appointments yet. Click “New Appointment” to add one."
      : "No appointments match your search or filters.";

  return (
    <>
      <PageHeader
        title="Appointments"
        subtitle="Manage grooming schedules and appointment status."
      >
        <Button onClick={openNewForm} className="w-full sm:w-auto">
          <Plus size={18} />
          New Appointment
        </Button>
      </PageHeader>

      <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />

      {refreshProblem && (
        <div
          role="status"
          className="mb-4 flex flex-col gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            {refreshProblem.savedText} The change was saved successfully, but
            the appointment list could not be refreshed, so what you see may be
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
          icon={CalendarDays}
          label="Today's Appointments"
          value={summary.today}
          hint="Not counting cancelled"
        />
        <StatCard
          icon={Clock}
          label="Pending"
          value={summary.pending}
          hint="Waiting for confirmation"
        />
        <StatCard
          icon={Scissors}
          label="In Progress"
          value={summary.inProgress}
          hint="Being groomed now"
        />
        <StatCard
          icon={ClipboardCheck}
          label="Completed"
          value={summary.completed}
          hint="All finished appointments"
        />
      </div>

      <div className="mt-4 space-y-4 sm:mt-6">
        <AppointmentFilters
          filters={filters}
          statuses={APPOINTMENT_STATUSES}
          hasFilters={hasFilters}
          onChange={setFilters}
          onReset={() => setFilters(NO_FILTERS)}
        />

        <p className="text-sm text-muted">
          Showing {visibleAppointments.length} of {appointments.length}{" "}
          appointments
        </p>

        <AppointmentTable
          appointments={visibleAppointments}
          emptyMessage={emptyMessage}
          role={user.role}
          onView={(appointment) => setSelectedId(appointment.id)}
          onEdit={openEditForm}
          onStatusChange={handleStatusChange}
          onCancel={askToCancel}
        />
      </div>

      {/* Pop-ups. Each one is only on the screen while its state says it should be. */}
      {showForm && (
        <AppointmentFormModal
          appointment={editingAppointment}
          options={options}
          onSave={handleSave}
          onClose={closeForm}
        />
      )}

      {selectedAppointment && (
        <AppointmentDetailsModal
          appointment={selectedAppointment}
          role={user.role}
          onClose={() => setSelectedId(null)}
          onEdit={openEditForm}
          onStatusChange={handleStatusChange}
          onCancel={askToCancel}
        />
      )}

      {cancelTarget && (
        <ConfirmDialog
          title="Cancel appointment?"
          message={`Cancel ${cancelTarget.id} for ${cancelTarget.pet} (${cancelTarget.customer}) on ${formatShortDate(
            cancelTarget.date,
          )} at ${formatTime(cancelTarget.time)}? A cancelled appointment cannot be changed afterwards.`}
          confirmLabel="Cancel Appointment"
          cancelLabel="Keep Appointment"
          onConfirm={handleConfirmCancel}
          onCancel={() => setCancelTarget(null)}
        />
      )}
    </>
  );
}
