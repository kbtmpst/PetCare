// BUSINESS LAYER: appointments, using the REAL backend (/api/appointments) through the data layer.
// This sits NEXT TO the old mock appointmentService.js, which stays because the Dashboard, Transactions and Analytics
// still use it. This file is for the Appointments page.
//
// What this file does:
//   - reads the appointments and adds what the table shows: the pet name, breed, species and the owner name
//     (the backend sends only ids, so the names are looked up from the pets and customers)
//   - the page calculations: summary cards, search / status / date filter
//   - which buttons to show for a status AND a role (the backend still has the last word)
//   - create, edit and status change, turning API errors into messages for the page
//
// What this file does NOT do:
//   - decide the price or the owner (the backend takes the price and duration from the service, and the owner from the pet)
//   - check for overlapping times (the backend does, under a lock, and answers 409 when the time is taken)
//   - create the payment record when an appointment is Completed (the backend does it in the same transaction)
//   - delete anything (the backend has no DELETE for appointments: an appointment is cancelled)
//
// The "viewer" is { role, customerId } (from the logged-in user).
//   admin and staff   see every appointment and can look up every customer
//   anyone else       is treated like a customer: only their own appointments and pets, and only their own customer record
import * as appointmentApiRepository from "../../data/repositories/appointmentApiRepository.js";
import * as petApiRepository from "../../data/repositories/petApiRepository.js";
import * as customerApiRepository from "../../data/repositories/customerApiRepository.js";
import * as serviceApiRepository from "../../data/repositories/serviceApiRepository.js";
import { ApiError } from "../../data/api/apiClient.js";
import { validateAppointment } from "../validators/appointmentValidator.js";
import { toISODate } from "../utils/format.js";

export const APPOINTMENT_STATUSES = [
  "Pending",
  "Confirmed",
  "In Progress",
  "Completed",
  "Cancelled",
];

const STAFF_ROLES = ["admin", "staff"];
const isStaffViewer = (viewer) => STAFF_ROLES.includes(viewer?.role);
const isStaffRole = (role) => STAFF_ROLES.includes(role);

// A plain positive whole number (as a number or as text like "5").
const isValidId = (id) =>
  Number.isInteger(Number(id)) &&
  Number(id) > 0 &&
  String(id ?? "").trim() !== "";

const fullNameOf = (customer) => `${customer.firstName} ${customer.lastName}`;

// ---------------------------------------------------------------------------
// What each role may do with each status (the same rules as the backend, so the page only shows buttons that work)
// ---------------------------------------------------------------------------

// Staff and admin can work with any appointment that is not finished.
const STAFF_OPEN = ["Pending", "Confirmed", "In Progress"];

// The next step for staff and admin. A customer never moves an appointment forward.
const NEXT_STATUS = {
  Pending: { status: "Confirmed", label: "Confirm" },
  Confirmed: { status: "In Progress", label: "Start" },
  "In Progress": { status: "Completed", label: "Complete" },
};

// Edit: staff and admin while the appointment is open; a customer only while it is still Pending.
// An unknown or missing role is treated like a customer (the most limited).
export function canEdit(status, role) {
  if (isStaffRole(role)) return STAFF_OPEN.includes(status);
  return status === "Pending";
}

// Cancel: staff and admin while open; a customer only while Pending or Confirmed.
export function canCancel(status, role) {
  if (isStaffRole(role)) return STAFF_OPEN.includes(status);
  return status === "Pending" || status === "Confirmed";
}

// The "Confirm / Start / Complete" button: { status, label }, or null when there is none (customers never get one).
export function getNextStatusAction(status, role) {
  if (!isStaffRole(role)) return null;
  const next = NEXT_STATUS[status];
  return next ? { ...next } : null;
}

// ---------------------------------------------------------------------------
// Reading data
// ---------------------------------------------------------------------------

// A customer without a linked customer profile cannot use appointments (the backend answers 403), so nothing is requested.
const hasNoProfile = (viewer) =>
  !isStaffViewer(viewer) && !isValidId(viewer?.customerId);

// The customers that can be looked up: everyone for admin and staff, only themselves for a customer.
async function readVisibleCustomers(viewer) {
  if (isStaffViewer(viewer)) return customerApiRepository.getCustomers();
  return [
    await customerApiRepository.getCustomerById(Number(viewer.customerId)),
  ];
}

// The page shows the appointment with the pet and owner names added.
//   owner  = the owner the appointment was BOOKED with (appointment.customerId), not the pet's current owner
//   pet    = a pet that can no longer be found (for example moved to another owner, for a customer) shows as "Pet #id"
//   service name = the name the appointment was booked with (the backend keeps it on the appointment)
function toPageAppointment(appointment, pets, customers) {
  const pet = pets.find((item) => item.id === appointment.petId);
  const owner = customers.find((item) => item.id === appointment.customerId);
  return {
    ...appointment,
    pet: pet ? pet.name : `Pet #${appointment.petId}`,
    breed: pet ? pet.breed : "",
    species: pet ? pet.species : "",
    customer: owner ? fullNameOf(owner) : "Unknown owner",
    service: appointment.service || "Unknown",
  };
}

// Newest date first, then earliest time, then id (so the order never jumps around).
function compareAppointments(a, b) {
  return (
    b.date.localeCompare(a.date) || a.time.localeCompare(b.time) || a.id - b.id
  );
}

// All appointments this viewer may see, with pet, breed, species and customer added.
// If a request fails, the error is thrown to the page (nothing is hidden or guessed).
export async function getAppointmentList(viewer) {
  if (hasNoProfile(viewer)) return [];

  const [appointments, pets, customers] = await Promise.all([
    appointmentApiRepository.getAppointments(),
    petApiRepository.getPets(),
    readVisibleCustomers(viewer),
  ]);
  return appointments
    .map((appointment) => toPageAppointment(appointment, pets, customers))
    .sort(compareAppointments);
}

// What the New / Edit form needs: { pets, services }.
// Pets carry "ownerName" (the pet's CURRENT owner, which is who a new booking is for). A customer only gets their own pets.
// The form itself hides inactive services, except the one an appointment already uses.
export async function getFormOptions(viewer) {
  if (hasNoProfile(viewer)) return { pets: [], services: [] };

  const [pets, customers, services] = await Promise.all([
    petApiRepository.getPets(),
    readVisibleCustomers(viewer),
    serviceApiRepository.getServices(),
  ]);
  const petOptions = pets
    .map((pet) => {
      const owner = customers.find((item) => item.id === pet.customerId);
      return { ...pet, ownerName: owner ? fullNameOf(owner) : "Unknown owner" };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  return { pets: petOptions, services };
}

// ---------------------------------------------------------------------------
// Calculations for the page
// ---------------------------------------------------------------------------

// The numbers on the summary cards, calculated from the list.
export function getAppointmentSummary(appointments) {
  const today = toISODate();
  const countByStatus = (status) =>
    appointments.filter((a) => a.status === status).length;

  return {
    // Cancelled appointments do not count as "today's appointments" (same rule as the Dashboard).
    today: appointments.filter(
      (a) => a.date === today && a.status !== "Cancelled",
    ).length,
    pending: countByStatus("Pending"),
    inProgress: countByStatus("In Progress"),
    completed: countByStatus("Completed"),
  };
}

// filters = { search, status, date }. Search matches the appointment id, pet name or owner name (ids are numbers,
// so every value is turned into text first).
export function filterAppointments(appointments, filters) {
  const term = String(filters.search ?? "")
    .trim()
    .toLowerCase();
  const status = filters.status ?? "";
  const date = filters.date ?? "";

  return appointments.filter((appointment) => {
    const matchesSearch =
      term === "" ||
      [appointment.id, appointment.pet, appointment.customer].some((value) =>
        String(value ?? "")
          .toLowerCase()
          .includes(term),
      );
    const matchesStatus = status === "" || appointment.status === status;
    const matchesDate = date === "" || appointment.date === date;

    return matchesSearch && matchesStatus && matchesDate;
  });
}

// ---------------------------------------------------------------------------
// Create, edit, status change
// ---------------------------------------------------------------------------

// The backend field names are the same as the form's, so they can be shown as they are.
// (There is no "price" field: the price is set by the service and cannot be typed.)
const FORM_FIELDS = ["petId", "serviceId", "date", "time", "notes"];

// Turns a thrown error into a message. Unknown (non-API) errors are not hidden: they are thrown again.
function apiErrorOrThrow(error) {
  if (!(error instanceof ApiError)) throw error;
  return error;
}

// For create / update: { ok: false, errors }. A 400 puts each message on its form field. Everything else
// (0 = server down, 401, 403 = not allowed, 404, 409 = time taken, 500) shows the server's message for the whole form.
function failureFromError(error) {
  const apiError = apiErrorOrThrow(error);

  if (apiError.status === 400) {
    const errors = {};
    for (const [field, message] of Object.entries(apiError.errors ?? {})) {
      if (FORM_FIELDS.includes(field)) errors[field] = message;
    }
    if (Object.keys(errors).length === 0) errors.general = apiError.message;
    return { ok: false, errors };
  }
  return { ok: false, errors: { general: apiError.message } };
}

// Checks the form and builds exactly what the backend accepts. Returns { errors } or { record }.
// Only these five fields are ever sent: the price, duration, owner and status are decided by the backend.
function buildAppointmentRecord(form, existing) {
  const errors = validateAppointment(form, existing);
  if (Object.keys(errors).length > 0) return { errors };

  return {
    record: {
      petId: Number(form.petId),
      serviceId: Number(form.serviceId),
      date: form.date,
      time: form.time,
      notes: (form.notes ?? "").trim(),
    },
  };
}

// Returns { ok: true, appointment } or { ok: false, errors }. The page reloads the list after saving.
export async function createAppointment(form) {
  const { errors, record } = buildAppointmentRecord(form, null);
  if (errors) return { ok: false, errors };

  try {
    const appointment =
      await appointmentApiRepository.createAppointment(record);
    return { ok: true, appointment };
  } catch (error) {
    return failureFromError(error);
  }
}

// Returns { ok: true, appointment } or { ok: false, errors }.
// The current appointment is read first, because an appointment that keeps its original date may still be saved
// even when that date has passed. The backend checks the rest (who may edit it, whether it is still open, the time).
export async function updateAppointment(id, form) {
  if (!isValidId(id))
    return { ok: false, errors: { general: "Appointment not found." } };

  try {
    const existing = await appointmentApiRepository.getAppointmentById(
      Number(id),
    );
    const { errors, record } = buildAppointmentRecord(form, existing);
    if (errors) return { ok: false, errors };

    const appointment = await appointmentApiRepository.updateAppointment(
      Number(id),
      record,
    );
    return { ok: true, appointment };
  } catch (error) {
    return failureFromError(error);
  }
}

// Moves an appointment to the next step, or to "Cancelled".
// Returns { ok: true, appointment } or { ok: false, error: "message" }.
// The backend decides if the move is allowed. A stale click (the status already changed) gives its 409 message,
// and a customer trying a staff-only step gives its 403 message.
export async function changeAppointmentStatus(id, newStatus) {
  if (!isValidId(id)) return { ok: false, error: "Appointment not found." };

  try {
    const appointment = await appointmentApiRepository.changeAppointmentStatus(
      Number(id),
      newStatus,
    );
    return { ok: true, appointment };
  } catch (error) {
    return { ok: false, error: apiErrorOrThrow(error).message };
  }
}

// Cancelling is a status change to "Cancelled".
export async function cancelAppointment(id) {
  return changeAppointmentStatus(id, "Cancelled");
}
