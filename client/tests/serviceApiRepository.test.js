// Tests the Batch 2A data layer (serviceApiRepository + appointmentApiRepository) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/data/api/apiClient.js";
import { saveToken, clearToken } from "../src/data/storage/tokenStorage.js";
import * as serviceRepo from "../src/data/repositories/serviceApiRepository.js";
import * as appointmentRepo from "../src/data/repositories/appointmentApiRepository.js";

const BASE = "http://localhost:5000/api";
let calls;

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function fakeBackend(handler) {
  calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, ...options });
    return handler(url, options);
  };
}

const service = (extra = {}) => ({
  id: 3,
  name: "Grooming",
  description: "Bath",
  price: 500,
  durationMinutes: 60,
  active: true,
  ...extra,
});

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

test("getServices reads GET /services with the token and returns the data list", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", count: 1, data: [service()] }),
  );
  const list = await serviceRepo.getServices();
  assert.deepEqual(list, [service()]);
  assert.equal(calls[0].url, `${BASE}/services`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].body, undefined);
});

test("getServices sends ?active= only when asked with true or false", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", count: 0, data: [] }));
  await serviceRepo.getServices({ active: true });
  await serviceRepo.getServices({ active: false });
  await serviceRepo.getServices({});
  assert.equal(calls[0].url, `${BASE}/services?active=true`);
  assert.equal(calls[1].url, `${BASE}/services?active=false`);
  assert.equal(calls[2].url, `${BASE}/services`);
});

test("getServiceById reads GET /services/:id", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", data: service({ id: 7 }) }),
  );
  const found = await serviceRepo.getServiceById(7);
  assert.equal(found.id, 7);
  assert.equal(calls[0].url, `${BASE}/services/7`);
});

test("createService POSTs the fields to /services and returns the created service", async () => {
  const fields = {
    name: "Dental",
    description: "",
    price: 300,
    durationMinutes: 30,
    active: true,
  };
  fakeBackend((url, options) =>
    jsonResponse(201, {
      status: "ok",
      data: { id: 9, ...JSON.parse(options.body) },
    }),
  );
  const created = await serviceRepo.createService(fields);
  assert.equal(created.id, 9);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, `${BASE}/services`);
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.deepEqual(JSON.parse(calls[0].body), fields);
});

test("updateService PUTs the fields to /services/:id", async () => {
  const fields = {
    name: "Dental+",
    description: "x",
    price: 350,
    durationMinutes: 45,
    active: false,
  };
  fakeBackend((url, options) =>
    jsonResponse(200, {
      status: "ok",
      data: { id: 9, ...JSON.parse(options.body) },
    }),
  );
  const updated = await serviceRepo.updateService(9, fields);
  assert.equal(updated.name, "Dental+");
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, `${BASE}/services/9`);
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.deepEqual(JSON.parse(calls[0].body), fields);
});

test("setServiceActive PATCHes { active } to /services/:id/status", async () => {
  fakeBackend((url, options) =>
    jsonResponse(200, {
      status: "ok",
      data: service({ active: JSON.parse(options.body).active }),
    }),
  );
  const off = await serviceRepo.setServiceActive(3, false);
  assert.equal(off.active, false);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].url, `${BASE}/services/3/status`);
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.deepEqual(JSON.parse(calls[0].body), { active: false });
});

test("there is no delete function (the backend has no DELETE /services)", () => {
  assert.equal(serviceRepo.deleteService, undefined);
  assert.deepEqual(Object.keys(serviceRepo).sort(), [
    "createService",
    "getServiceById",
    "getServices",
    "setServiceActive",
    "updateService",
  ]);
});

test("backend errors keep their status, message and field errors (duplicate name = 409)", async () => {
  fakeBackend(() =>
    jsonResponse(409, {
      status: "error",
      message: "Validation failed.",
      errors: { name: "A service with this name already exists." },
    }),
  );
  await assert.rejects(
    () => serviceRepo.createService({ name: "Grooming" }),
    (error) =>
      error instanceof ApiError &&
      error.status === 409 &&
      error.errors.name === "A service with this name already exists.",
  );
});

test("a 400 validation error keeps its status, message and field errors", async () => {
  fakeBackend(() =>
    jsonResponse(400, {
      status: "error",
      message: "Validation failed.",
      errors: { price: "Price must be between 0 and 100000." },
    }),
  );
  await assert.rejects(
    () => serviceRepo.updateService(3, { name: "Grooming", price: -5 }),
    (error) =>
      error instanceof ApiError &&
      error.status === 400 &&
      error.message === "Validation failed." &&
      error.errors.price === "Price must be between 0 and 100000.",
  );
});

test("a 404 not found keeps its status and message", async () => {
  fakeBackend(() =>
    jsonResponse(404, { status: "error", message: "Service not found." }),
  );
  await assert.rejects(
    () => serviceRepo.getServiceById(999),
    (error) =>
      error instanceof ApiError &&
      error.status === 404 &&
      error.message === "Service not found.",
  );
  assert.equal(calls[0].url, `${BASE}/services/999`);
});

test("a 403 (staff trying to write) is reported as an ApiError with status 403", async () => {
  fakeBackend(() =>
    jsonResponse(403, {
      status: "error",
      message: "You do not have permission to do this.",
    }),
  );
  await assert.rejects(
    () => serviceRepo.setServiceActive(3, true),
    (error) => error instanceof ApiError && error.status === 403,
  );
});

test("getAppointments reads GET /appointments and sends only the filters that were given", async () => {
  fakeBackend(() =>
    jsonResponse(200, {
      status: "ok",
      count: 1,
      data: [{ id: 1, serviceId: 3 }],
    }),
  );
  const list = await appointmentRepo.getAppointments();
  assert.deepEqual(list, [{ id: 1, serviceId: 3 }]);
  await appointmentRepo.getAppointments({
    status: "Pending",
    petId: 5,
    serviceId: 3,
    date: "",
  });
  assert.equal(calls[0].url, `${BASE}/appointments`);
  assert.equal(calls[1].url, `${BASE}/appointments?status=Pending&petId=5`); // serviceId is not a backend filter: not sent
  assert.equal(calls[1].headers.Authorization, "Bearer TOKEN-1");
});

test("appointment repository has no delete function (only the five legitimate exports)", () => {
  assert.deepEqual(Object.keys(appointmentRepo).sort(), [
    "changeAppointmentStatus",
    "createAppointment",
    "getAppointmentById",
    "getAppointments",
    "updateAppointment",
  ]);
});
