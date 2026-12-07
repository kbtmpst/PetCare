// BUSINESS LAYER: the rules for customers, using the REAL backend.
// This file sits NEXT TO the old customerService.js (which still uses the mock data). Nothing is removed.
// The Customers page will switch to this file in the next batch.
//
// What this layer does:
//   - joins customers with their pets and adds fullName, pets and petCount
//   - checks the form before sending it, and turns backend errors into messages for the form
//   - search, sort and the summary numbers for the page
//
// It does NOT decide who may do what. The backend does (admin and staff for everything, a customer only for their own
// record). If the backend says no (403), the message is shown. Nothing here tries to work around that.
//
// Results of create / update always look like { ok: true, customer } or { ok: false, errors }
// (errors.general = a message for the whole form).
import * as customerApiRepository from "../../data/repositories/customerApiRepository.js";
import * as petApiRepository from "../../data/repositories/petApiRepository.js";
import { ApiError } from "../../data/api/apiClient.js";
import { validateCustomer } from "../validators/customerValidator.js";
import { toISODate } from "../utils/format.js";

export const CUSTOMER_SORT_OPTIONS = [
  { value: "name", label: "Name (A–Z)" },
  { value: "newest", label: "Newest registered" },
  { value: "pets", label: "Most pets" },
];

// The database limits that the shared form validator does not check (customers.contact_number and customers.email).
const MAX_CONTACT_LENGTH = 30;
const MAX_EMAIL_LENGTH = 255;

// ---------------------------------------------------------------------------
// Backend record -> what the page shows
// ---------------------------------------------------------------------------

const fullNameOf = (customer) => `${customer.firstName} ${customer.lastName}`;

// Adds fullName, and (when the pets are known) pets and petCount. Nothing else is added or changed.
function toPageCustomer(customer, pets) {
  const page = { ...customer, fullName: fullNameOf(customer) };
  if (pets !== undefined) {
    page.pets = pets;
    page.petCount = pets.length;
  }
  return page;
}

// ---------------------------------------------------------------------------
// Reading data
// ---------------------------------------------------------------------------

// All customers (in the backend's order, A-Z by last name), each one extended with:
//   fullName  "Maria Santos"
//   pets      the pets whose customerId matches this customer's id
//   petCount  how many pets that is (0 when there are none)
// If either request fails, the error is thrown to the page (nothing is hidden or guessed).
export async function getCustomerList() {
  const [customers, pets] = await Promise.all([
    customerApiRepository.getCustomers(),
    petApiRepository.getPets(),
  ]);

  const petsByCustomer = new Map();
  for (const pet of pets) {
    if (!petsByCustomer.has(pet.customerId))
      petsByCustomer.set(pet.customerId, []);
    petsByCustomer.get(pet.customerId).push(pet);
  }

  return customers.map((customer) =>
    toPageCustomer(customer, petsByCustomer.get(customer.id) ?? []),
  );
}

// One customer with their pets (fullName, pets, petCount). The backend decides who may read which customer:
// a customer asking for someone else's record gets a 403, which is thrown to the caller.
export async function getCustomerDetails(id) {
  const [customer, pets] = await Promise.all([
    customerApiRepository.getCustomerById(id),
    petApiRepository.getPets({ customerId: id }),
  ]);
  return toPageCustomer(customer, pets);
}

// The logged-in customer's OWN record (fullName added, no pets: the Profile page does not show them).
// customerId comes from the logged-in user. A missing or invalid id returns null without asking the backend.
// The backend still checks ownership: any other id gives a 403, which is thrown to the caller.
export async function getMyCustomerRecord(customerId) {
  if (!isValidId(customerId)) return null;
  const customer = await customerApiRepository.getCustomerById(
    Number(customerId),
  );
  return toPageCustomer(customer);
}

// ---------------------------------------------------------------------------
// Calculations for the page (the same rules as the mock path, on the list the page already has)
// ---------------------------------------------------------------------------

// The numbers on the summary cards. They are calculated from the list, never typed in by hand.
export function getCustomerSummary(customers) {
  const thisMonth = toISODate().slice(0, 7); // "2026-11"

  return {
    total: customers.length,
    newThisMonth: customers.filter(
      (c) => c.dateRegistered.slice(0, 7) === thisMonth,
    ).length,
    withPets: customers.filter((c) => c.petCount > 0).length,
    totalPets: customers.reduce((sum, c) => sum + c.petCount, 0),
  };
}

// Keeps only the digits and "+" of a phone number: "0917 123-4567" -> "09171234567".
function keepDigits(text) {
  return text.replace(/[^\d+]/g, "");
}

// Search by name, customer ID or contact number.
// A phone search ignores spaces and dashes, so "0917123" finds "0917 123 4567".
export function filterCustomers(customers, search) {
  const term = search.trim().toLowerCase();
  if (term === "") return customers;

  const looksLikePhoneNumber = /^[\d\s+\-().]+$/.test(term);
  const digitsTerm = keepDigits(term);

  return customers.filter((customer) => {
    const matchesName = customer.fullName.toLowerCase().includes(term);
    const matchesId = String(customer.id).includes(term); // ids are numbers now
    const matchesPhone =
      looksLikePhoneNumber &&
      digitsTerm !== "" &&
      keepDigits(customer.contactNumber).includes(digitsTerm);
    return matchesName || matchesId || matchesPhone;
  });
}

// Returns a sorted copy of the list. sortBy is one of the "value"s in CUSTOMER_SORT_OPTIONS.
export function sortCustomers(customers, sortBy) {
  const sorted = [...customers];
  const byName = (a, b) => a.fullName.localeCompare(b.fullName);

  if (sortBy === "newest") {
    sorted.sort(
      (a, b) =>
        b.dateRegistered.localeCompare(a.dateRegistered) || byName(a, b),
    );
  } else if (sortBy === "pets") {
    sorted.sort((a, b) => b.petCount - a.petCount || byName(a, b));
  } else {
    sorted.sort(byName);
  }
  return sorted;
}

// ---------------------------------------------------------------------------
// Create / edit
// ---------------------------------------------------------------------------

// Checks the form (the shared rules plus the database limits) and builds the record to send, or returns { errors }.
function buildCustomerRecord(form) {
  const errors = validateCustomer(form);

  // The shared validator does not check these two limits, but the database (and so the backend) does.
  if (
    !errors.contactNumber &&
    form.contactNumber.trim().length > MAX_CONTACT_LENGTH
  ) {
    errors.contactNumber = `Contact number must be ${MAX_CONTACT_LENGTH} characters or fewer.`;
  }
  if (!errors.email && (form.email || "").trim().length > MAX_EMAIL_LENGTH) {
    errors.email = `Email must be ${MAX_EMAIL_LENGTH} characters or fewer.`;
  }
  if (Object.keys(errors).length > 0) return { errors };

  return {
    record: {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      contactNumber: form.contactNumber.trim(),
      email: (form.email || "").trim().toLowerCase(),
      address: (form.address || "").trim(),
    },
  };
}

// The backend field names are the same as the form's, so they can be shown as they are.
const FORM_FIELDS = [
  "firstName",
  "lastName",
  "contactNumber",
  "email",
  "address",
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
  // 0 (server down), 401, 403 (not allowed), 404 (customer not found), 500 ...: the message of the error is shown.
  return { ok: false, errors: { general: error.message } };
}

// A customer id must be a whole number above 0 (plain numeric ids).
const isValidId = (id) =>
  Number.isInteger(Number(id)) && Number(id) > 0 && String(id).trim() !== "";

// Returns { ok: true, customer } or { ok: false, errors }. The page reloads the list after saving:
// the returned customer has fullName but no pets or petCount.
export async function createCustomer(form) {
  const { errors, record } = buildCustomerRecord(form);
  if (errors) return { ok: false, errors };

  try {
    const customer = await customerApiRepository.createCustomer(record);
    return { ok: true, customer: toPageCustomer(customer) };
  } catch (error) {
    return failureFromError(error);
  }
}

// Returns { ok: true, customer } or { ok: false, errors }. The backend checks that the customer exists and that the
// logged-in user may change it (admin and staff: any customer; a customer: only their own).
export async function updateCustomer(id, form) {
  if (!isValidId(id))
    return { ok: false, errors: { general: "Customer not found." } };

  const { errors, record } = buildCustomerRecord(form);
  if (errors) return { ok: false, errors };

  try {
    const customer = await customerApiRepository.updateCustomer(
      Number(id),
      record,
    );
    return { ok: true, customer: toPageCustomer(customer) };
  } catch (error) {
    return failureFromError(error);
  }
}

// There is no deleteCustomer / checkCustomerDeletion here on purpose: the backend has no DELETE /customers.
