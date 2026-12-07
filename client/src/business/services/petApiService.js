// BUSINESS LAYER: the rules for pets, using the REAL backend.
// This file sits NEXT TO the old petService.js (which still uses the mock data, and which Appointments and Dashboard
// still need). Nothing is removed. The Pets page will switch to this file in a later batch.
//
// What this layer does:
//   - reads pets and adds the owner's name and contact number to each one
//   - gives the Owner dropdown the right choices for the logged-in role
//   - reads a pet's grooming history (its appointments)
//   - checks the form before sending it, and turns backend errors into messages for the form
//   - search and the summary numbers for the page
//
// Who is asking: functions that read data take a "viewer" = { role, customerId } (both come from the logged-in user).
//   admin and staff   see every pet, and every customer can be an owner
//   anyone else       is treated as a customer: only their OWN pets, and they are the only possible owner.
//                     The customers list is NEVER requested for them (the backend would answer 403).
// It does NOT decide who may change which pet. The backend does (a customer only their own pets, and the owner must
// stay themselves). If the backend says no (403), the message is shown. Nothing here works around that.
//
// Results of create / update always look like { ok: true, pet } or { ok: false, errors }
// (errors.general = a message for the whole form).
//
// There is no deletePet here on purpose: the backend has no DELETE /pets endpoint.
// The backend also keeps existing appointments under the owner they were booked with when a pet gets a new owner,
// so nothing here moves appointments between owners.
import * as petApiRepository from "../../data/repositories/petApiRepository.js";
import * as customerApiRepository from "../../data/repositories/customerApiRepository.js";
import * as appointmentApiRepository from "../../data/repositories/appointmentApiRepository.js";
import { ApiError } from "../../data/api/apiClient.js";
import { validatePet } from "../validators/petValidator.js";

const STAFF_ROLES = ["admin", "staff"];
const isStaffViewer = (viewer) => STAFF_ROLES.includes(viewer?.role);

// An id must be a whole number above 0 (plain numeric ids).
const isValidId = (id) =>
  Number.isInteger(Number(id)) &&
  Number(id) > 0 &&
  String(id ?? "").trim() !== "";

const fullNameOf = (customer) => `${customer.firstName} ${customer.lastName}`;

// ---------------------------------------------------------------------------
// Reading data
// ---------------------------------------------------------------------------

// The customers that can be looked up for this viewer: everyone for admin and staff, only themselves for a customer.
// A customer without a linked profile has nobody (and no request is sent).
async function readVisibleCustomers(viewer) {
  if (isStaffViewer(viewer)) return customerApiRepository.getCustomers();
  if (!isValidId(viewer?.customerId)) return [];
  return [
    await customerApiRepository.getCustomerById(Number(viewer.customerId)),
  ];
}

// Adds the owner's details to a pet by looking the owner up through pet.customerId.
function withOwner(pet, customers) {
  const owner = customers.find((customer) => customer.id === pet.customerId);
  return {
    ...pet,
    ownerName: owner ? fullNameOf(owner) : "Unknown owner",
    ownerContact: owner ? owner.contactNumber : "",
  };
}

// All pets this viewer may see (A-Z by name), each one extended with ownerName and ownerContact.
// A customer without a linked profile gets an empty list and no request is sent (the page explains why).
// If a request fails, the error is thrown to the page (nothing is hidden or guessed).
export async function getPetList(viewer) {
  if (!isStaffViewer(viewer) && !isValidId(viewer?.customerId)) return [];

  const [pets, customers] = await Promise.all([
    petApiRepository.getPets(),
    readVisibleCustomers(viewer),
  ]);
  return pets
    .map((pet) => withOwner(pet, customers))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

// The choices for the pet form's Owner dropdown (A-Z by name): every customer for admin and staff,
// only the customer themselves for a customer. Each choice is { id, fullName, contactNumber }.
export async function getOwnerOptions(viewer) {
  const customers = await readVisibleCustomers(viewer);
  return customers
    .map((customer) => ({
      id: customer.id,
      fullName: fullNameOf(customer),
      contactNumber: customer.contactNumber,
    }))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}

// The appointments of one pet, newest first. Used for the "Grooming History" in the pet details window.
// The backend already limits this by role (a customer only receives their own appointments) and gives each
// appointment its service name. An invalid pet id gives an empty list and no request.
export async function getPetHistory(petId) {
  if (!isValidId(petId)) return [];
  const appointments = await appointmentApiRepository.getAppointments({
    petId: Number(petId),
  });
  return [...appointments].sort(
    (a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time),
  );
}

// ---------------------------------------------------------------------------
// Calculations for the page (the same rules as the mock path, on the list the page already has)
// ---------------------------------------------------------------------------

// The numbers on the summary cards. They are calculated from the list, never typed in by hand.
export function getPetSummary(pets) {
  const countBySpecies = (species) =>
    pets.filter((pet) => pet.species === species).length;
  return {
    total: pets.length,
    dogs: countBySpecies("Dog"),
    cats: countBySpecies("Cat"),
    other: countBySpecies("Other"),
  };
}

// Search by pet name, owner name, breed or pet ID (ids are numbers, so they are turned into text first),
// and filter by species ("" means all species).
export function filterPets(pets, filters) {
  const term = (filters.search ?? "").trim().toLowerCase();
  const species = filters.species ?? "";

  return pets.filter((pet) => {
    const matchesSearch =
      term === "" ||
      [pet.name, pet.ownerName, pet.breed, pet.id].some((text) =>
        String(text ?? "")
          .toLowerCase()
          .includes(term),
      );
    const matchesSpecies = species === "" || pet.species === species;
    return matchesSearch && matchesSpecies;
  });
}

// ---------------------------------------------------------------------------
// Create / edit
// ---------------------------------------------------------------------------

// Turns the form values into what the backend expects, or returns { errors } if something is wrong.
function buildPetRecord(form) {
  const errors = validatePet(form);

  // The form's dropdown gives the owner's id as text ("4"). The backend needs a real whole number.
  if (!errors.customerId && !isValidId(form.customerId)) {
    errors.customerId = "Please select the pet's owner.";
  }
  if (Object.keys(errors).length > 0) return { errors };

  return {
    record: {
      customerId: Number(form.customerId),
      name: form.name.trim(),
      species: form.species,
      breed: form.breed.trim(),
      birthDate: form.birthDate || "",
      sex: form.sex,
      notes: (form.notes || "").trim(),
    },
  };
}

// The backend field names are the same as the form's, so they can be shown as they are.
const FORM_FIELDS = [
  "customerId",
  "name",
  "species",
  "breed",
  "birthDate",
  "sex",
  "notes",
];

// Turns a thrown error into { ok: false, errors }. Unknown (non-API) errors are not hidden: they are thrown again.
function failureFromError(error) {
  if (!(error instanceof ApiError)) throw error;

  if (error.status === 400) {
    const errors = {};
    for (const [field, message] of Object.entries(error.errors ?? {})) {
      if (FORM_FIELDS.includes(field)) errors[field] = message;
    }
    if (Object.keys(errors).length === 0) errors.general = error.message;
    return { ok: false, errors };
  }
  // 0 (server down), 401, 403 (not allowed), 404 (pet or owner not found), 500 ...: the message of the error is shown.
  return { ok: false, errors: { general: error.message } };
}

// Returns { ok: true, pet } or { ok: false, errors }. The page reloads the list after saving.
export async function createPet(form) {
  const { errors, record } = buildPetRecord(form);
  if (errors) return { ok: false, errors };

  try {
    const pet = await petApiRepository.createPet(record);
    return { ok: true, pet };
  } catch (error) {
    return failureFromError(error);
  }
}

// Returns { ok: true, pet } or { ok: false, errors }. The backend checks that the pet and the owner exist and that
// the logged-in user may change this pet. The owner can be changed (by admin and staff); existing appointments
// keep the owner they were booked with, which is the backend's rule.
export async function updatePet(id, form) {
  if (!isValidId(id))
    return { ok: false, errors: { general: "Pet not found." } };

  const { errors, record } = buildPetRecord(form);
  if (errors) return { ok: false, errors };

  try {
    const pet = await petApiRepository.updatePet(Number(id), record);
    return { ok: true, pet };
  } catch (error) {
    return failureFromError(error);
  }
}
