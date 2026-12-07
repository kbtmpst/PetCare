// BUSINESS LAYER: the rules for grooming services, using the REAL backend.
// This file sits NEXT TO the old serviceService.js (which still uses the mock data). Nothing is removed.
// The Services page will switch to this file in piece 3.
//
// What this layer does:
//   - turns the backend record ({ active: true }) into what the page shows ({ status: "Active" }) and back again
//   - counts the appointments of each service (read-only appointment API)
//   - checks the form before sending it, and turns backend errors into messages for the form
//   - decides who may change services: only the admin (the backend checks this too, this only hides the buttons)
//
// Results always look like { ok: true, service } or { ok: false, errors } (errors.general = a message for the whole form).
import * as serviceApiRepository from "../../data/repositories/serviceApiRepository.js";
import * as appointmentApiRepository from "../../data/repositories/appointmentApiRepository.js";
import { ApiError } from "../../data/api/apiClient.js";
import { validateService } from "../validators/serviceValidator.js";

// The choices of the status filter on the page. "" means "show all".
export const SERVICE_STATUS_FILTERS = [
  { value: "", label: "All statuses" },
  { value: "Active", label: "Active" },
  { value: "Inactive", label: "Inactive" },
];

const ADMIN_ONLY_MESSAGE = "Only an administrator can change services.";

// ---------------------------------------------------------------------------
// Who may do what
// ---------------------------------------------------------------------------

// Only the admin may add or edit services or switch them on and off. Staff can look but not change.
export function canManageServices(role) {
  return role === "admin";
}

// ---------------------------------------------------------------------------
// Backend record <-> page values
// ---------------------------------------------------------------------------

const statusFromActive = (active) => (active ? "Active" : "Inactive");

// The page works with "status" ("Active"/"Inactive") and "appointmentCount"; the backend only knows "active".
function toPageService(service, appointmentCount) {
  return {
    ...service,
    status: statusFromActive(service.active),
    appointmentCount,
  };
}

// How many appointments use each service: { [serviceId]: count }.
function countAppointmentsByService(appointments) {
  const counts = {};
  for (const appointment of appointments) {
    counts[appointment.serviceId] = (counts[appointment.serviceId] ?? 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Reading data
// ---------------------------------------------------------------------------

// All services (A-Z by name), each one extended with status and appointmentCount (every appointment counts,
// whatever its status). If the server cannot be reached or refuses, the error is thrown to the page.
export async function getServiceList() {
  const [services, appointments] = await Promise.all([
    serviceApiRepository.getServices(),
    appointmentApiRepository.getAppointments(),
  ]);
  const counts = countAppointmentsByService(appointments);

  return services
    .map((service) => toPageService(service, counts[service.id] ?? 0))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Calculations for the page (the same rules as the mock path, on the list the page already has)
// ---------------------------------------------------------------------------

export function getServiceSummary(services) {
  const totalPrice = services.reduce((sum, service) => sum + service.price, 0);
  return {
    total: services.length,
    active: services.filter((service) => service.active).length,
    inactive: services.filter((service) => !service.active).length,
    averagePrice:
      services.length > 0 ? Math.round(totalPrice / services.length) : 0,
  };
}

// Search by service name, description or service ID, and filter by status ("" means all statuses).
export function filterServices(services, filters) {
  const term = filters.search.trim().toLowerCase();

  return services.filter((service) => {
    const matchesSearch =
      term === "" ||
      [service.name, service.description, String(service.id)].some((text) =>
        (text ?? "").toLowerCase().includes(term),
      );
    const matchesStatus =
      filters.status === "" || service.status === filters.status;
    return matchesSearch && matchesStatus;
  });
}

// ---------------------------------------------------------------------------
// Create / edit / switch on and off
// ---------------------------------------------------------------------------

// Checks the form (same rules as the backend) and builds the record to send, or returns { errors }.
function buildServiceRecord(form) {
  const errors = validateService(form);

  // The backend only accepts plain prices with at most 2 decimals (650, 19.99). Say so before sending.
  if (!errors.price && !/^\d+(\.\d{1,2})?$/.test(String(form.price).trim())) {
    errors.price =
      "Price must be a plain number with at most 2 decimal places, for example 650 or 19.99.";
  }
  if (Object.keys(errors).length > 0) return { errors };

  return {
    record: {
      name: form.name.trim(),
      description: (form.description || "").trim(),
      price: Number(form.price),
      durationMinutes: Number(form.durationMinutes),
      active: form.status === "Active",
    },
  };
}

// The backend names the on/off field "active"; the form calls it "status".
const BACKEND_FIELD_TO_FORM_FIELD = {
  name: "name",
  description: "description",
  price: "price",
  durationMinutes: "durationMinutes",
  active: "status",
};

// Turns a thrown error into { ok: false, errors }. Unknown (non-API) errors are not hidden: they are thrown again.
function failureFromError(error) {
  if (!(error instanceof ApiError)) throw error;

  if (error.status === 400 || error.status === 409) {
    const errors = {};
    for (const [field, message] of Object.entries(error.errors ?? {})) {
      const formField = BACKEND_FIELD_TO_FORM_FIELD[field];
      if (formField) errors[formField] = message;
    }
    if (Object.keys(errors).length === 0) errors.general = error.message;
    return { ok: false, errors };
  }
  if (error.status === 403)
    return { ok: false, errors: { general: ADMIN_ONLY_MESSAGE } };
  if (error.status === 404)
    return {
      ok: false,
      errors: {
        general:
          "Service not found. It may have been removed. Please reload the page.",
      },
    };
  return { ok: false, errors: { general: error.message } }; // 0 (server down), 401, 500 ...
}

// A service id must be a whole number above 0 (plain numeric ids).
const isValidId = (id) =>
  Number.isInteger(Number(id)) && Number(id) > 0 && String(id).trim() !== "";

// "role" is the logged-in user's role. A non-admin is refused here, before anything is sent.

// Returns { ok: true, service } or { ok: false, errors }.
export async function createService(form, role) {
  if (!canManageServices(role))
    return { ok: false, errors: { general: ADMIN_ONLY_MESSAGE } };

  const { errors, record } = buildServiceRecord(form);
  if (errors) return { ok: false, errors };

  try {
    const service = await serviceApiRepository.createService(record);
    return { ok: true, service: toPageService(service, 0) }; // a brand-new service has no appointments
  } catch (error) {
    return failureFromError(error);
  }
}

// Returns { ok: true, service } or { ok: false, errors }.
// Appointments keep the service name and price they were booked with, so editing a service
// never changes old appointments or past revenue.
// The returned service has no appointmentCount: the page reloads the list after saving.
export async function updateService(id, form, role) {
  if (!canManageServices(role))
    return { ok: false, errors: { general: ADMIN_ONLY_MESSAGE } };
  if (!isValidId(id))
    return { ok: false, errors: { general: "Service not found." } };

  const { errors, record } = buildServiceRecord(form);
  if (errors) return { ok: false, errors };

  try {
    const service = await serviceApiRepository.updateService(
      Number(id),
      record,
    );
    return { ok: true, service: toPageService(service, undefined) };
  } catch (error) {
    return failureFromError(error);
  }
}

// Switches a service on or off. "status" is "Active" or "Inactive".
// Returns { ok: true, service } or { ok: false, errors }.
export async function setServiceStatus(id, status, role) {
  if (!canManageServices(role))
    return { ok: false, errors: { general: ADMIN_ONLY_MESSAGE } };
  if (!isValidId(id))
    return { ok: false, errors: { general: "Service not found." } };
  if (status !== "Active" && status !== "Inactive")
    return { ok: false, errors: { status: "Please select a status." } };

  try {
    const service = await serviceApiRepository.setServiceActive(
      Number(id),
      status === "Active",
    );
    return { ok: true, service: toPageService(service, undefined) };
  } catch (error) {
    return failureFromError(error);
  }
}

// There is no deleteService / checkServiceDeletion here on purpose: the backend has no DELETE /services.
// To stop offering a service, set it to Inactive.
