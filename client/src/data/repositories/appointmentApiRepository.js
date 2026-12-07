// DATA LAYER: the Appointments calls to the real backend (/api/appointments). No rules here, only the requests.
// Batch 2A added the read call (getAppointments) to count how many appointments use each service.
// The Appointments integration added getAppointmentById, createAppointment, updateAppointment and
// changeAppointmentStatus to THIS same file, so nothing is duplicated.
//
// An appointment from the backend looks like:
//   { id: 12, petId: 7, customerId: 4, serviceId: 3, service: "Full Grooming", price: 800,
//     durationMinutes: 90, date: "2026-12-05", time: "09:30", notes: "", status: "Pending" }
// It has NO pet name, owner name or breed. The business layer adds those from the pets and customers.
//
// The backend decides who may do what (this file does not check roles):
//   list / get one   admin and staff any appointment; a customer only their OWN
//   create           admin and staff for any pet; a customer only for their OWN pets (otherwise 403)
//   update           admin and staff any open appointment; a customer only their own Pending one
//   status change    admin and staff the next step or cancel; a customer can only cancel their own
//                    Pending or Confirmed appointment
// A time that overlaps another appointment is answered with 409 (the backend checks it under a lock).
import { request } from "../api/apiClient.js";

// Reads appointments. Optional filters: { status, date, petId, customerId }. Only the filters you pass are sent.
export async function getAppointments(filters = {}) {
  const parts = [];
  for (const key of ["status", "date", "petId", "customerId"]) {
    const value = filters[key];
    if (value !== undefined && value !== null && value !== "")
      parts.push(`${key}=${encodeURIComponent(value)}`);
  }
  const query = parts.length > 0 ? `?${parts.join("&")}` : "";
  const answer = await request("GET", `/appointments${query}`);
  return answer.data;
}

// Reads one appointment by its numeric id.
export async function getAppointmentById(id) {
  const answer = await request(
    "GET",
    `/appointments/${encodeURIComponent(id)}`,
  );
  return answer.data;
}

// Books an appointment. "fields" = { petId, serviceId, date, time, notes }. Returns the new appointment.
// The backend ignores anything else (customerId, price, duration, status): it decides those itself.
export async function createAppointment(fields) {
  const answer = await request("POST", "/appointments", { body: fields });
  return answer.data;
}

// Changes the details of one appointment. Same fields as createAppointment. The status is NOT changed here.
export async function updateAppointment(id, fields) {
  const answer = await request(
    "PUT",
    `/appointments/${encodeURIComponent(id)}`,
    { body: fields },
  );
  return answer.data;
}

// Moves an appointment to a new status (the next step, or "Cancelled"). Sends { status }. Returns the appointment.
export async function changeAppointmentStatus(id, status) {
  const answer = await request(
    "PATCH",
    `/appointments/${encodeURIComponent(id)}/status`,
    { body: { status } },
  );
  return answer.data;
}

// There is no deleteAppointment here on purpose: the backend has no DELETE /appointments endpoint
// (an appointment is cancelled, not removed, so the history stays correct).
