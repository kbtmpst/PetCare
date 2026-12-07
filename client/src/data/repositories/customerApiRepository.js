// DATA LAYER: the Customers calls to the real backend (/api/customers). No rules here, only the requests.
// This file sits NEXT TO the old mock customerRepository.js, which other pages still use. It does not replace it.
//
// A customer from the backend looks like:
//   { id: 4, firstName: "Maria", lastName: "Santos", contactNumber: "0917 123 4567",
//     email: "maria@example.com", address: "...", dateRegistered: "2026-11-26" }
// It has no fullName, pets or petCount: the business layer adds those.
//
// Who may call what (the BACKEND decides, this file does not check roles):
//   list, create      admin and staff only (a customer gets 403)
//   get one, update   admin and staff for any id; a customer only for their OWN customer id (otherwise 403)
import { request } from "../api/apiClient.js";

// Reads all customers (A-Z by last name). Optional { search }: the backend matches name, email or phone number.
export async function getCustomers({ search } = {}) {
  const query =
    typeof search === "string" && search !== ""
      ? `?search=${encodeURIComponent(search)}`
      : "";
  const answer = await request("GET", `/customers${query}`);
  return answer.data;
}

// Reads one customer by its numeric id.
export async function getCustomerById(id) {
  const answer = await request("GET", `/customers/${encodeURIComponent(id)}`);
  return answer.data;
}

// Creates a customer. "fields" = { firstName, lastName, contactNumber, email, address }.
export async function createCustomer(fields) {
  const answer = await request("POST", "/customers", { body: fields });
  return answer.data;
}

// Replaces the details of one customer. Same fields as createCustomer (an empty email or address is cleared).
export async function updateCustomer(id, fields) {
  const answer = await request("PUT", `/customers/${encodeURIComponent(id)}`, {
    body: fields,
  });
  return answer.data;
}

// There is no deleteCustomer here on purpose: the backend has no DELETE /customers endpoint.
