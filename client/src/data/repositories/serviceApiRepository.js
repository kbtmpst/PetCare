// DATA LAYER: the Services calls to the real backend (/api/services). No rules here, only the requests.
// This file sits NEXT TO the old mock serviceRepository.js, which other pages still use. It does not replace it.
//
// A service from the backend looks like:
//   { id: 3, name: "Grooming", description: "...", price: 500, durationMinutes: 60, active: true }
import { request } from "../api/apiClient.js";

// Reads all services. Every logged-in role may do this.
// Pass { active: true } or { active: false } to ask the backend for only active / only inactive services.
export async function getServices({ active } = {}) {
  const query = typeof active === "boolean" ? `?active=${active}` : "";
  const answer = await request("GET", `/services${query}`);
  return answer.data;
}

// Reads one service by its numeric id.
export async function getServiceById(id) {
  const answer = await request("GET", `/services/${encodeURIComponent(id)}`);
  return answer.data;
}

// Creates a service (admin only, the backend checks). "fields" = { name, description, price, durationMinutes, active }.
export async function createService(fields) {
  const answer = await request("POST", "/services", { body: fields });
  return answer.data;
}

// Updates a service (admin only, the backend checks). Same fields as createService.
export async function updateService(id, fields) {
  const answer = await request("PUT", `/services/${encodeURIComponent(id)}`, {
    body: fields,
  });
  return answer.data;
}

// Turns a service on or off (admin only, the backend checks). Sends { active: true | false }.
export async function setServiceActive(id, active) {
  const answer = await request(
    "PATCH",
    `/services/${encodeURIComponent(id)}/status`,
    { body: { active } },
  );
  return answer.data;
}

// There is no deleteService here on purpose: the backend has no DELETE /services endpoint.
