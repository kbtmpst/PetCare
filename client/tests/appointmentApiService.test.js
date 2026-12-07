// Tests the Appointments business layer (appointmentApiService) against a FAKE backend.
// The real repositories and the real apiClient run; only fetch is faked. Nothing here uses the real server or database.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ApiError } from "../src/data/api/apiClient.js";
import { saveToken, clearToken } from "../src/data/storage/tokenStorage.js";
import * as service from "../src/business/services/appointmentApiService.js";
import { toISODate } from "../src/business/utils/format.js";

const BASE = "http://localhost:5000/api";
let calls;

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const ok = (data, status = 200) =>
  jsonResponse(
    status,
    Array.isArray(data)
      ? { status: "ok", count: data.length, data }
      : { status: "ok", data },
  );
const fail = (status, message, errors) =>
  jsonResponse(status, {
    status: "error",
    message,
    ...(errors ? { errors } : {}),
  });

// routes = { "GET /pets": () => response, ... } keyed by method + path (without the base url and query string).
function fakeBackend(routes) {
  calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method ?? "GET";
    const path = url.replace(BASE, "").split("?")[0];
    calls.push({
      method,
      path,
      url,
      body: options.body === undefined ? undefined : JSON.parse(options.body),
    });
    const handler = routes[`${method} ${path}`];
    if (!handler) throw new Error(`unexpected request: ${method} ${path}`);
    return handler(options);
  };
}
const paths = () => calls.map((call) => `${call.method} ${call.path}`);

const STAFF = { role: "staff", customerId: null };
const ADMIN = { role: "admin", customerId: null };
const CUSTOMER = { role: "customer", customerId: 4 };

const maria = {
  id: 4,
  firstName: "Maria",
  lastName: "Santos",
  contactNumber: "0917",
  email: "",
  address: "",
  dateRegistered: "2026-01-01",
};
const jose = {
  id: 5,
  firstName: "Jose",
  lastName: "Reyes",
  contactNumber: "0918",
  email: "",
  address: "",
  dateRegistered: "2026-01-02",
};
const mochi = {
  id: 7,
  customerId: 4,
  name: "Mochi",
  species: "Dog",
  breed: "Shih Tzu",
  birthDate: "",
  sex: "Female",
  notes: "",
};
const biscuit = {
  id: 8,
  customerId: 5,
  name: "Biscuit",
  species: "Cat",
  breed: "Persian",
  birthDate: "",
  sex: "Male",
  notes: "",
};
const fullGrooming = {
  id: 3,
  name: "Full Grooming",
  description: "",
  price: 800,
  durationMinutes: 90,
  active: true,
};
const oldBath = {
  id: 2,
  name: "Old Bath",
  description: "",
  price: 300,
  durationMinutes: 30,
  active: false,
};

const appt = (extra = {}) => ({
  id: 12,
  petId: 7,
  customerId: 4,
  serviceId: 3,
  service: "Full Grooming",
  price: 800,
  durationMinutes: 90,
  date: "2026-12-05",
  time: "09:30",
  notes: "",
  status: "Pending",
  ...extra,
});

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

// ---- reading: staff and admin ------------------------------------------------------------------------------------

test("staff load appointments, pets and ALL customers, and every row gets pet, breed, species and owner", async () => {
  fakeBackend({
    "GET /appointments": () => ok([appt()]),
    "GET /pets": () => ok([mochi, biscuit]),
    "GET /customers": () => ok([maria, jose]),
  });
  const list = await service.getAppointmentList(STAFF);
  assert.deepEqual(paths().sort(), [
    "GET /appointments",
    "GET /customers",
    "GET /pets",
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].pet, "Mochi");
  assert.equal(list[0].breed, "Shih Tzu");
  assert.equal(list[0].species, "Dog");
  assert.equal(list[0].customer, "Maria Santos");
  assert.equal(list[0].service, "Full Grooming");
  assert.equal(list[0].price, 800); // the backend fields are kept
  assert.equal(list[0].status, "Pending");
});

test("admin loads the same way as staff", async () => {
  fakeBackend({
    "GET /appointments": () => ok([appt()]),
    "GET /pets": () => ok([mochi]),
    "GET /customers": () => ok([maria]),
  });
  const list = await service.getAppointmentList(ADMIN);
  assert.equal(list[0].customer, "Maria Santos");
  assert.ok(paths().includes("GET /customers"));
});

test("the owner shown is the BOOKING-TIME owner (appointment.customerId), not the pet's current owner", async () => {
  // The pet now belongs to Jose (5), but the appointment was booked while Maria (4) owned it.
  fakeBackend({
    "GET /appointments": () => ok([appt({ customerId: 4 })]),
    "GET /pets": () => ok([{ ...mochi, customerId: 5 }]),
    "GET /customers": () => ok([maria, jose]),
  });
  const list = await service.getAppointmentList(STAFF);
  assert.equal(list[0].customer, "Maria Santos");
  assert.equal(list[0].pet, "Mochi");
});

test("a pet that cannot be found shows as Pet #id, and an owner that cannot be found as Unknown owner", async () => {
  fakeBackend({
    "GET /appointments": () => ok([appt({ petId: 99, customerId: 77 })]),
    "GET /pets": () => ok([mochi]),
    "GET /customers": () => ok([maria]),
  });
  const [row] = await service.getAppointmentList(STAFF);
  assert.equal(row.pet, "Pet #99");
  assert.equal(row.breed, "");
  assert.equal(row.species, "");
  assert.equal(row.customer, "Unknown owner");
});

test("the service name is the booked name from the appointment (with 'Unknown' only when it is empty)", async () => {
  fakeBackend({
    "GET /appointments": () =>
      ok([appt({ id: 1, service: "Spa Day" }), appt({ id: 2, service: "" })]),
    "GET /pets": () => ok([mochi]),
    "GET /customers": () => ok([maria]),
  });
  const list = await service.getAppointmentList(STAFF);
  assert.equal(list.find((a) => a.id === 1).service, "Spa Day");
  assert.equal(list.find((a) => a.id === 2).service, "Unknown");
});

test("rows are sorted: newest date first, then earliest time, then id", async () => {
  fakeBackend({
    "GET /appointments": () =>
      ok([
        appt({ id: 1, date: "2026-12-01", time: "09:00" }),
        appt({ id: 4, date: "2026-12-05", time: "14:00" }),
        appt({ id: 3, date: "2026-12-05", time: "09:00" }),
        appt({ id: 2, date: "2026-12-05", time: "09:00" }),
      ]),
    "GET /pets": () => ok([mochi]),
    "GET /customers": () => ok([maria]),
  });
  const list = await service.getAppointmentList(STAFF);
  assert.deepEqual(
    list.map((a) => a.id),
    [2, 3, 4, 1],
  );
});

test("a failed request is thrown to the page (not hidden)", async () => {
  fakeBackend({
    "GET /appointments": () => fail(500, "Server error."),
    "GET /pets": () => ok([]),
    "GET /customers": () => ok([]),
  });
  await assert.rejects(
    () => service.getAppointmentList(STAFF),
    (error) => error instanceof ApiError && error.status === 500,
  );
  fakeBackend({
    "GET /appointments": () => ok([]),
    "GET /pets": () => ok([]),
    "GET /customers": () => fail(403, "No."),
  });
  await assert.rejects(
    () => service.getAppointmentList(STAFF),
    (error) => error instanceof ApiError && error.status === 403,
  );
});

// ---- reading: customers ------------------------------------------------------------------------------------------

test("a customer NEVER calls GET /customers: only their own record is read, and it names the owner", async () => {
  fakeBackend({
    "GET /appointments": () => ok([appt()]),
    "GET /pets": () => ok([mochi]),
    "GET /customers/4": () => ok(maria),
  });
  const list = await service.getAppointmentList(CUSTOMER);
  assert.deepEqual(paths().sort(), [
    "GET /appointments",
    "GET /customers/4",
    "GET /pets",
  ]);
  assert.ok(!paths().includes("GET /customers"));
  assert.equal(list[0].customer, "Maria Santos");
  assert.equal(list[0].pet, "Mochi");
});

test("a customer whose appointment points to a pet they no longer have sees Pet #id", async () => {
  fakeBackend({
    "GET /appointments": () => ok([appt({ petId: 8 })]),
    "GET /pets": () => ok([mochi]),
    "GET /customers/4": () => ok(maria),
  });
  const [row] = await service.getAppointmentList(CUSTOMER);
  assert.equal(row.pet, "Pet #8");
  assert.equal(row.customer, "Maria Santos");
});

test("a customer without a customer profile gets an empty list and NO request is sent", async () => {
  fakeBackend({});
  for (const viewer of [
    { role: "customer", customerId: null },
    { role: "customer" },
    { role: "customer", customerId: "abc" },
    undefined,
  ]) {
    assert.deepEqual(await service.getAppointmentList(viewer), []);
    assert.deepEqual(await service.getFormOptions(viewer), {
      pets: [],
      services: [],
    });
  }
  assert.equal(calls.length, 0);
});

// ---- form options ------------------------------------------------------------------------------------------------

test("staff form options: pets A-Z with the CURRENT owner's name, and services with their active flag", async () => {
  fakeBackend({
    "GET /pets": () =>
      ok([mochi, biscuit, { ...mochi, id: 9, name: "Alfie", customerId: 5 }]),
    "GET /customers": () => ok([maria, jose]),
    "GET /services": () => ok([fullGrooming, oldBath]),
  });
  const options = await service.getFormOptions(ADMIN);
  assert.deepEqual(
    options.pets.map((p) => [p.name, p.ownerName]),
    [
      ["Alfie", "Jose Reyes"],
      ["Biscuit", "Jose Reyes"],
      ["Mochi", "Maria Santos"],
    ],
  );
  assert.deepEqual(options.services, [fullGrooming, oldBath]);
  assert.ok(paths().includes("GET /customers"));
});

test("customer form options: only their own pets and their own name, and no GET /customers", async () => {
  fakeBackend({
    "GET /pets": () => ok([mochi]),
    "GET /customers/4": () => ok(maria),
    "GET /services": () => ok([fullGrooming]),
  });
  const options = await service.getFormOptions(CUSTOMER);
  assert.deepEqual(
    options.pets.map((p) => [p.id, p.ownerName]),
    [[7, "Maria Santos"]],
  );
  assert.deepEqual(options.services, [fullGrooming]);
  assert.ok(!paths().includes("GET /customers"));
});

// ---- summary and filter ------------------------------------------------------------------------------------------

test("the summary counts today (without Cancelled), pending, in progress and completed", () => {
  const today = toISODate();
  const list = [
    { status: "Pending", date: today },
    { status: "Cancelled", date: today },
    { status: "In Progress", date: today },
    { status: "Completed", date: "2020-01-01" },
    { status: "Completed", date: today },
    { status: "Pending", date: "2099-01-01" },
  ];
  assert.deepEqual(service.getAppointmentSummary(list), {
    today: 3,
    pending: 2,
    inProgress: 1,
    completed: 2,
  });
  assert.deepEqual(service.getAppointmentSummary([]), {
    today: 0,
    pending: 0,
    inProgress: 0,
    completed: 0,
  });
});

const rows = [
  {
    id: 12,
    pet: "Mochi",
    customer: "Maria Santos",
    status: "Pending",
    date: "2026-12-05",
  },
  {
    id: 120,
    pet: "Biscuit",
    customer: "Jose Reyes",
    status: "Confirmed",
    date: "2026-12-05",
  },
  {
    id: 7,
    pet: "Alfie",
    customer: "Maria Santos",
    status: "Pending",
    date: "2026-12-06",
  },
];
const none = { search: "", status: "", date: "" };

test("filter: no filters returns everything", () => {
  assert.equal(service.filterAppointments(rows, none).length, 3);
});

test("filter: search works on a NUMERIC id (no crash), pet name and owner name, ignoring case and spaces", () => {
  assert.deepEqual(
    service
      .filterAppointments(rows, { ...none, search: "12" })
      .map((r) => r.id),
    [12, 120],
  );
  assert.deepEqual(
    service
      .filterAppointments(rows, { ...none, search: "  7 " })
      .map((r) => r.id),
    [7],
  );
  assert.deepEqual(
    service
      .filterAppointments(rows, { ...none, search: "mOCHi" })
      .map((r) => r.id),
    [12],
  );
  assert.deepEqual(
    service
      .filterAppointments(rows, { ...none, search: "santos" })
      .map((r) => r.id),
    [12, 7],
  );
  assert.deepEqual(
    service.filterAppointments(rows, { ...none, search: "zzz" }),
    [],
  );
});

test("filter: status and date filters, and all filters together", () => {
  assert.deepEqual(
    service
      .filterAppointments(rows, { ...none, status: "Pending" })
      .map((r) => r.id),
    [12, 7],
  );
  assert.deepEqual(
    service
      .filterAppointments(rows, { ...none, date: "2026-12-06" })
      .map((r) => r.id),
    [7],
  );
  assert.deepEqual(
    service
      .filterAppointments(rows, {
        search: "maria",
        status: "Pending",
        date: "2026-12-05",
      })
      .map((r) => r.id),
    [12],
  );
});

// ---- role-aware actions ------------------------------------------------------------------------------------------

const STATUSES = [
  "Pending",
  "Confirmed",
  "In Progress",
  "Completed",
  "Cancelled",
];

test("the status list is the five statuses in order", () => {
  assert.deepEqual(service.APPOINTMENT_STATUSES, STATUSES);
});

test("canEdit: admin and staff while open; a customer only while Pending; nobody on Completed or Cancelled", () => {
  const expected = {
    admin: [true, true, true, false, false],
    staff: [true, true, true, false, false],
    customer: [true, false, false, false, false],
  };
  for (const [role, flags] of Object.entries(expected)) {
    STATUSES.forEach((status, i) =>
      assert.equal(
        service.canEdit(status, role),
        flags[i],
        `${role} ${status}`,
      ),
    );
  }
});

test("canCancel: admin and staff while open; a customer only while Pending or Confirmed; nobody on final statuses", () => {
  const expected = {
    admin: [true, true, true, false, false],
    staff: [true, true, true, false, false],
    customer: [true, true, false, false, false],
  };
  for (const [role, flags] of Object.entries(expected)) {
    STATUSES.forEach((status, i) =>
      assert.equal(
        service.canCancel(status, role),
        flags[i],
        `${role} ${status}`,
      ),
    );
  }
});

test("getNextStatusAction: staff and admin get Confirm / Start / Complete; customers and unknown roles never get one", () => {
  for (const role of ["admin", "staff"]) {
    assert.deepEqual(service.getNextStatusAction("Pending", role), {
      status: "Confirmed",
      label: "Confirm",
    });
    assert.deepEqual(service.getNextStatusAction("Confirmed", role), {
      status: "In Progress",
      label: "Start",
    });
    assert.deepEqual(service.getNextStatusAction("In Progress", role), {
      status: "Completed",
      label: "Complete",
    });
    assert.equal(service.getNextStatusAction("Completed", role), null);
    assert.equal(service.getNextStatusAction("Cancelled", role), null);
  }
  for (const role of ["customer", "", undefined, null, "owner", "ADMIN"]) {
    for (const status of STATUSES)
      assert.equal(
        service.getNextStatusAction(status, role),
        null,
        `${role} ${status}`,
      );
  }
});

test("an unknown or missing role gets the most limited rights (the customer rules)", () => {
  for (const role of [undefined, null, "", "manager", "Admin"]) {
    assert.equal(service.canEdit("Confirmed", role), false);
    assert.equal(service.canEdit("Pending", role), true);
    assert.equal(service.canCancel("In Progress", role), false);
    assert.equal(service.canCancel("Confirmed", role), true);
  }
});

test("getNextStatusAction returns a copy (changing it does not change the rule)", () => {
  const action = service.getNextStatusAction("Pending", "staff");
  action.label = "Hacked";
  assert.equal(
    service.getNextStatusAction("Pending", "staff").label,
    "Confirm",
  );
});

// ---- create ------------------------------------------------------------------------------------------------------

const goodForm = {
  petId: "7",
  serviceId: "3",
  date: "2099-12-05",
  time: "09:30",
  notes: "  Nervous around dryers  ",
};

test("create: validation errors block the request (nothing is sent)", async () => {
  fakeBackend({});
  const result = await service.createAppointment({
    petId: "",
    serviceId: "",
    date: "",
    time: "",
    notes: "",
  });
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.petId &&
      result.errors.serviceId &&
      result.errors.date &&
      result.errors.time,
  );
  const past = await service.createAppointment({
    ...goodForm,
    date: "2000-01-01",
  });
  assert.ok(past.errors.date);
  const longNotes = await service.createAppointment({
    ...goodForm,
    notes: "x".repeat(301),
  });
  assert.ok(longNotes.errors.notes);
  assert.equal(calls.length, 0);
});

test("create: sends exactly the five fields (numeric ids, trimmed notes) even when the form carries price, owner or status", async () => {
  fakeBackend({ "POST /appointments": () => ok(appt(), 201) });
  const result = await service.createAppointment({
    ...goodForm,
    price: "1",
    customerId: "9",
    status: "Completed",
    durationMinutes: "5",
    id: "1",
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.appointment, appt());
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, {
    petId: 7,
    serviceId: 3,
    date: "2099-12-05",
    time: "09:30",
    notes: "Nervous around dryers",
  });
  assert.deepEqual(Object.keys(calls[0].body).sort(), [
    "date",
    "notes",
    "petId",
    "serviceId",
    "time",
  ]);
});

test("create: missing notes are sent as an empty text", async () => {
  fakeBackend({ "POST /appointments": () => ok(appt(), 201) });
  await service.createAppointment({
    petId: "7",
    serviceId: "3",
    date: "2099-12-05",
    time: "09:30",
  });
  assert.equal(calls[0].body.notes, "");
});

test("create: a 400 puts each message on its form field, and unknown fields go to the whole form", async () => {
  fakeBackend({
    "POST /appointments": () =>
      fail(400, "Validation failed.", {
        serviceId: "This service is not available for booking.",
        time: "Use HH:MM.",
      }),
  });
  assert.deepEqual(await service.createAppointment(goodForm), {
    ok: false,
    errors: {
      serviceId: "This service is not available for booking.",
      time: "Use HH:MM.",
    },
  });

  fakeBackend({
    "POST /appointments": () =>
      fail(400, "Validation failed.", { price: "Nope." }),
  });
  assert.deepEqual(await service.createAppointment(goodForm), {
    ok: false,
    errors: { general: "Validation failed." },
  });

  fakeBackend({ "POST /appointments": () => fail(400, "Bad request.") });
  assert.deepEqual(await service.createAppointment(goodForm), {
    ok: false,
    errors: { general: "Bad request." },
  });
});

test("create: a 409 time conflict is shown for the whole form, with the message the backend sent", async () => {
  const staffMessage =
    "That time overlaps appointment 5 (9:00 AM to 10:30 AM).";
  fakeBackend({ "POST /appointments": () => fail(409, staffMessage) });
  assert.deepEqual(await service.createAppointment(goodForm), {
    ok: false,
    errors: { general: staffMessage },
  });

  const customerMessage =
    "That time is not available. Please choose a different time.";
  fakeBackend({ "POST /appointments": () => fail(409, customerMessage) });
  assert.deepEqual(await service.createAppointment(goodForm), {
    ok: false,
    errors: { general: customerMessage },
  });
});

test("create: 403, 404, 401, 500 and a down server all show their message for the whole form", async () => {
  for (const [status, message] of [
    [403, "You do not have permission to do this."],
    [404, "Pet 7 was not found."],
    [401, "Authentication required."],
    [500, "Server error."],
  ]) {
    fakeBackend({ "POST /appointments": () => fail(status, message) });
    assert.deepEqual(
      await service.createAppointment(goodForm),
      { ok: false, errors: { general: message } },
      String(status),
    );
  }
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const down = await service.createAppointment(goodForm);
  assert.equal(down.ok, false);
  assert.equal(typeof down.errors.general, "string");
});

// A successful answer whose "data" cannot be read throws a plain RangeError (not an ApiError): a programming-style error.
const brokenAnswer = () =>
  jsonResponse(200, {
    get data() {
      throw new RangeError("boom");
    },
  });

test("create: an unexpected (non-API) error is thrown again, not hidden", async () => {
  fakeBackend({ "POST /appointments": brokenAnswer });
  await assert.rejects(() => service.createAppointment(goodForm), RangeError);
});

// ---- update ------------------------------------------------------------------------------------------------------

test("update: reads the appointment, then sends PUT with exactly the five fields and numeric ids", async () => {
  fakeBackend({
    "GET /appointments/12": () => ok(appt()),
    "PUT /appointments/12": () => ok(appt({ time: "10:30" })),
  });
  const result = await service.updateAppointment("12", {
    ...goodForm,
    time: "10:30",
    price: "5",
    status: "Completed",
    customerId: "9",
  });
  assert.equal(result.ok, true);
  assert.equal(result.appointment.time, "10:30");
  assert.deepEqual(paths(), ["GET /appointments/12", "PUT /appointments/12"]);
  assert.deepEqual(calls[1].body, {
    petId: 7,
    serviceId: 3,
    date: "2099-12-05",
    time: "10:30",
    notes: "Nervous around dryers",
  });
});

test("update: an appointment that keeps its original (now past) date can still be saved, but a NEW past date cannot", async () => {
  fakeBackend({
    "GET /appointments/12": () => ok(appt({ date: "2020-01-01" })),
    "PUT /appointments/12": () => ok(appt({ date: "2020-01-01" })),
  });
  const kept = await service.updateAppointment(12, {
    ...goodForm,
    date: "2020-01-01",
  });
  assert.equal(kept.ok, true);

  fakeBackend({
    "GET /appointments/12": () => ok(appt({ date: "2020-01-01" })),
  });
  const moved = await service.updateAppointment(12, {
    ...goodForm,
    date: "2020-02-02",
  });
  assert.equal(moved.ok, false);
  assert.ok(moved.errors.date);
  assert.deepEqual(paths(), ["GET /appointments/12"]); // no PUT was sent
});

test("update: validation errors block the PUT", async () => {
  fakeBackend({ "GET /appointments/12": () => ok(appt()) });
  const result = await service.updateAppointment(12, {
    ...goodForm,
    petId: "",
    time: "",
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.petId && result.errors.time);
  assert.deepEqual(paths(), ["GET /appointments/12"]);
});

test("update: a bad id sends no request", async () => {
  fakeBackend({});
  for (const id of ["", "abc", 0, -3, 1.5, null, undefined]) {
    assert.deepEqual(
      await service.updateAppointment(id, goodForm),
      { ok: false, errors: { general: "Appointment not found." } },
      String(id),
    );
  }
  assert.equal(calls.length, 0);
});

test("update: 400 maps to fields; 409 (time taken, or no longer Pending for a customer), 403 and 404 show for the whole form", async () => {
  fakeBackend({
    "GET /appointments/12": () => ok(appt()),
    "PUT /appointments/12": () =>
      fail(400, "Validation failed.", { date: "Date cannot be in the past." }),
  });
  assert.deepEqual(await service.updateAppointment(12, goodForm), {
    ok: false,
    errors: { date: "Date cannot be in the past." },
  });

  for (const [status, message] of [
    [409, "That time is not available. Please choose a different time."],
    [409, "Only a Pending appointment can be edited."],
    [403, "You do not have permission to do this."],
  ]) {
    fakeBackend({
      "GET /appointments/12": () => ok(appt()),
      "PUT /appointments/12": () => fail(status, message),
    });
    assert.deepEqual(
      await service.updateAppointment(12, goodForm),
      { ok: false, errors: { general: message } },
      message,
    );
  }

  // the first read can fail too (someone else's appointment for a customer, or a missing one for staff)
  fakeBackend({
    "GET /appointments/12": () =>
      fail(403, "You do not have permission to do this."),
  });
  assert.deepEqual(await service.updateAppointment(12, goodForm), {
    ok: false,
    errors: { general: "You do not have permission to do this." },
  });
  fakeBackend({
    "GET /appointments/12": () => fail(404, "Appointment 12 was not found."),
  });
  assert.deepEqual(await service.updateAppointment(12, goodForm), {
    ok: false,
    errors: { general: "Appointment 12 was not found." },
  });
});

// ---- status change -----------------------------------------------------------------------------------------------

test("status change: sends PATCH with { status } and returns the appointment", async () => {
  fakeBackend({
    "PATCH /appointments/12/status": () => ok(appt({ status: "Confirmed" })),
  });
  const result = await service.changeAppointmentStatus("12", "Confirmed");
  assert.deepEqual(result, {
    ok: true,
    appointment: appt({ status: "Confirmed" }),
  });
  assert.deepEqual(calls[0].body, { status: "Confirmed" });
  assert.equal(calls.length, 1);
});

test("status change: a 409 (stale click) or 403 (a customer's staff-only step) returns the message as { ok: false, error }", async () => {
  fakeBackend({
    "PATCH /appointments/12/status": () =>
      fail(409, "A Confirmed appointment cannot be changed to Confirmed."),
  });
  assert.deepEqual(await service.changeAppointmentStatus(12, "Confirmed"), {
    ok: false,
    error: "A Confirmed appointment cannot be changed to Confirmed.",
  });
  fakeBackend({
    "PATCH /appointments/12/status": () =>
      fail(403, "You do not have permission to do this."),
  });
  assert.deepEqual(await service.changeAppointmentStatus(12, "Completed"), {
    ok: false,
    error: "You do not have permission to do this.",
  });
  fakeBackend({
    "PATCH /appointments/12/status": () =>
      fail(404, "Appointment 12 was not found."),
  });
  assert.deepEqual(await service.changeAppointmentStatus(12, "Cancelled"), {
    ok: false,
    error: "Appointment 12 was not found.",
  });
});

test("status change: the service does not block a move itself (the backend is the authority)", async () => {
  fakeBackend({
    "PATCH /appointments/12/status": () => ok(appt({ status: "Completed" })),
  });
  const result = await service.changeAppointmentStatus(12, "Completed");
  assert.equal(result.ok, true);
});

test("status change: a bad id sends no request", async () => {
  fakeBackend({});
  for (const id of ["", "x", 0, -1, null, undefined]) {
    assert.deepEqual(
      await service.changeAppointmentStatus(id, "Cancelled"),
      { ok: false, error: "Appointment not found." },
      String(id),
    );
    assert.deepEqual(
      await service.cancelAppointment(id),
      { ok: false, error: "Appointment not found." },
      String(id),
    );
  }
  assert.equal(calls.length, 0);
});

test("cancelAppointment sends the status Cancelled", async () => {
  fakeBackend({
    "PATCH /appointments/12/status": () => ok(appt({ status: "Cancelled" })),
  });
  const result = await service.cancelAppointment(12);
  assert.equal(result.ok, true);
  assert.deepEqual(calls[0].body, { status: "Cancelled" });
});

test("status change: a down server gives a message, and an unexpected non-API error is thrown again", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const down = await service.changeAppointmentStatus(12, "Cancelled");
  assert.equal(down.ok, false);
  assert.equal(typeof down.error, "string");

  fakeBackend({ "PATCH /appointments/12/status": brokenAnswer });
  await assert.rejects(
    () => service.changeAppointmentStatus(12, "Cancelled"),
    RangeError,
  );
});

test("update: an unexpected (non-API) error is thrown again, not hidden", async () => {
  fakeBackend({ "GET /appointments/12": brokenAnswer });
  await assert.rejects(
    () => service.updateAppointment(12, goodForm),
    RangeError,
  );
});

// ---- scope -------------------------------------------------------------------------------------------------------

test("there is no delete, no transaction creation and no client-side overlap check in this service", () => {
  assert.equal(service.deleteAppointment, undefined);
  assert.deepEqual(
    Object.keys(service).sort(),
    [
      "APPOINTMENT_STATUSES",
      "canCancel",
      "canEdit",
      "cancelAppointment",
      "changeAppointmentStatus",
      "createAppointment",
      "filterAppointments",
      "getAppointmentList",
      "getAppointmentSummary",
      "getFormOptions",
      "getNextStatusAction",
      "updateAppointment",
    ].sort(),
  );
  const source = readFileSync(
    new URL(
      "../src/business/services/appointmentApiService.js",
      import.meta.url,
    ),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /transactionRepository|findScheduleConflict|toMinutes/,
  );
  assert.doesNotMatch(
    source,
    /from "\.\.\/\.\.\/data\/repositories\/(appointmentRepository|petRepository|customerRepository|serviceRepository)\.js"/,
  ); // never the mock repositories
  assert.doesNotMatch(source, /from "\.\/appointmentService\.js"/);
});

// ---- 8A: the integrated code must not depend on the old mock modules ------------------------------------------------
// A mock module = sample data, the id generator, or one of the old mock repositories / services
// (customerRepository.js, petService.js, ...). The real ones have "Api" in the name (customerApiRepository.js ...).
const MOCK_MODULE =
  /data\/mock\/|data\/database\/idGenerator|\/(appointment|customer|pet|service|transaction)(Repository|Service)\.js$/;

// The paths a source file imports (static, re-exported and dynamic), read from the text so it works without a browser.
async function importedModulesOf(relativePath) {
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(
    new URL(`../src/${relativePath}`, import.meta.url),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .replace(/^\s*\/\/.*$/gm, "");
  const found = [];
  for (const match of text.matchAll(
    /^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gm,
  ))
    found.push(match[1]);
  for (const match of text.matchAll(/^\s*import\s+["']([^"']+)["']/gm))
    found.push(match[1]);
  for (const match of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g))
    found.push(match[1]);
  return found;
}

// Checks every listed file: none imports a mock module. Also proves the pattern itself still recognises a mock.
async function assertNoMockImports(files) {
  assert.ok(MOCK_MODULE.test("../../data/repositories/petRepository.js"));
  assert.ok(MOCK_MODULE.test("./transactionService.js"));
  assert.ok(
    MOCK_MODULE.test("../mock/sampleData.js") ||
      MOCK_MODULE.test("../data/mock/sampleData.js"),
  );
  assert.equal(
    MOCK_MODULE.test("../../data/repositories/petApiRepository.js"),
    false,
  );
  for (const file of files) {
    const imports = await importedModulesOf(file);
    assert.ok(
      imports.length > 0,
      `${file}: no imports were found (the check would prove nothing)`,
    );
    for (const path of imports)
      assert.doesNotMatch(path, MOCK_MODULE, `${file} imports ${path}`);
  }
}

// Does this file import something whose path contains one of these pieces?
async function assertImports(file, pieces) {
  const imports = await importedModulesOf(file);
  for (const piece of pieces)
    assert.ok(
      imports.some((path) => path.includes(piece)),
      `${file} should import ${piece}`,
    );
}

test("the real appointment service uses the real API repositories and no mock module", async () => {
  await assertNoMockImports(["business/services/appointmentApiService.js"]);
  await assertImports("business/services/appointmentApiService.js", [
    "appointmentApiRepository.js",
    "petApiRepository.js",
    "customerApiRepository.js",
    "serviceApiRepository.js",
  ]);
});
