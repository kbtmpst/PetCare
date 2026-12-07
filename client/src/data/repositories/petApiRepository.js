// DATA LAYER: the Pets calls to the real backend (/api/pets). No rules here, only the requests.
// Batch 2B added the read call (getPets) to show each customer's pets and pet counts.
// Batch 2C added getPetById, createPet and updatePet to THIS same file, so nothing is duplicated.
//
// A pet from the backend looks like:
//   { id: 7, customerId: 4, name: "Mochi", species: "Dog", breed: "Shih Tzu",
//     birthDate: "2024-03-15", sex: "Female", notes: "" }
//
// The backend decides whose pets come back (this file does not check roles):
//   admin and staff   all pets
//   a customer        only their OWN pets (the backend replaces any customerId filter with their own id)
// Get one / update: admin and staff any pet; a customer only a pet they own (otherwise 403).
// Create: admin and staff for any owner; a customer only with their OWN customerId (otherwise 403).
import { request } from "../api/apiClient.js";

// Reads pets (A-Z by name). Optional filters: { customerId, search }. Only the filters you pass are sent.
// customerId must be a plain positive whole number (the backend answers 400 otherwise).
export async function getPets({ customerId, search } = {}) {
  const parts = [];
  if (customerId !== undefined && customerId !== null && customerId !== "") {
    parts.push(`customerId=${encodeURIComponent(customerId)}`);
  }
  if (typeof search === "string" && search !== "") {
    parts.push(`search=${encodeURIComponent(search)}`);
  }
  const query = parts.length > 0 ? `?${parts.join("&")}` : "";
  const answer = await request("GET", `/pets${query}`);
  return answer.data;
}

// Reads one pet by its numeric id.
export async function getPetById(id) {
  const answer = await request("GET", `/pets/${encodeURIComponent(id)}`);
  return answer.data;
}

// Creates a pet. "fields" = { customerId, name, species, breed, birthDate, sex, notes }
// (birthDate and notes may be "" when empty). Returns the new pet.
export async function createPet(fields) {
  const answer = await request("POST", "/pets", { body: fields });
  return answer.data;
}

// Replaces the details of one pet. Same fields as createPet (an empty birthDate or notes is cleared).
// A customer must keep themselves as the owner (the backend answers 403 otherwise).
export async function updatePet(id, fields) {
  const answer = await request("PUT", `/pets/${encodeURIComponent(id)}`, {
    body: fields,
  });
  return answer.data;
}

// There is no deletePet here on purpose: the backend has no DELETE /pets endpoint
// (pets are kept so their appointment history stays correct).
