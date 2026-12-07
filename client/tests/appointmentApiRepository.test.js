// Tests the Appointments data layer (appointmentApiRepository) against a FAKE backend.
// Nothing here uses the real server, the real database or a browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/data/api/apiClient.js";
import {
  saveToken,
  clearToken,
  getToken,
} from "../src/data/storage/tokenStorage.js";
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

const appointment = (extra = {}) => ({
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
const fields = {
  petId: 7,
  serviceId: 3,
  date: "2026-12-05",
  time: "09:30",
  notes: "Nervous around dryers",
};

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

// ---- getAppointments (existing behavior, must not change) -------------------------------------------------------

test("getAppointments still reads GET /appointments and sends only the filters that were given", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", count: 1, data: [appointment()] }),
  );
  assert.deepEqual(await appointmentRepo.getAppointments(), [appointment()]);
  await appointmentRepo.getAppointments({
    status: "Pending",
    petId: 5,
    serviceId: 3,
    date: "",
  });
  await appointmentRepo.getAppointments({
    date: "2026-12-05",
    customerId: 4,
    status: null,
  });
  assert.equal(calls[0].url, `${BASE}/appointments`);
  assert.equal(calls[1].url, `${BASE}/appointments?status=Pending&petId=5`); // serviceId is not a backend filter: not sent
  assert.equal(
    calls[2].url,
    `${BASE}/appointments?date=2026-12-05&customerId=4`,
  );
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[1].headers.Authorization, "Bearer TOKEN-1");
});

// ---- getAppointmentById ----------------------------------------------------------------------------------------

test("getAppointmentById reads GET /appointments/:id with the token and returns the appointment", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: appointment() }));
  const result = await appointmentRepo.getAppointmentById(12);
  assert.deepEqual(result, appointment());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/appointments/12`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].body, undefined);
});

test("getAppointmentById encodes the id so it cannot change the URL path", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: appointment() }));
  await appointmentRepo.getAppointmentById("12/../pets");
  assert.equal(calls[0].url, `${BASE}/appointments/12%2F..%2Fpets`);
});

// ---- createAppointment -----------------------------------------------------------------------------------------

test("createAppointment sends POST /appointments with the token and the fields as the JSON body, and returns the new appointment", async () => {
  fakeBackend(() =>
    jsonResponse(201, {
      status: "ok",
      data: appointment({ notes: fields.notes }),
    }),
  );
  const result = await appointmentRepo.createAppointment(fields);
  assert.deepEqual(result, appointment({ notes: fields.notes }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/appointments`);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].body), fields);
});

test("createAppointment sends the body exactly as given (the business layer chooses the fields, the repository adds nothing)", async () => {
  fakeBackend(() => jsonResponse(201, { status: "ok", data: appointment() }));
  await appointmentRepo.createAppointment({
    petId: 7,
    serviceId: 3,
    date: "2026-12-05",
    time: "09:30",
    notes: "",
  });
  assert.deepEqual(JSON.parse(calls[0].body), {
    petId: 7,
    serviceId: 3,
    date: "2026-12-05",
    time: "09:30",
    notes: "",
  });
  assert.deepEqual(Object.keys(JSON.parse(calls[0].body)).sort(), [
    "date",
    "notes",
    "petId",
    "serviceId",
    "time",
  ]);
});

// ---- updateAppointment -----------------------------------------------------------------------------------------

test("updateAppointment sends PUT /appointments/:id with the token and the fields as the JSON body, and returns the appointment", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", data: appointment({ time: "10:30" }) }),
  );
  const result = await appointmentRepo.updateAppointment(12, {
    ...fields,
    time: "10:30",
  });
  assert.equal(result.time, "10:30");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/appointments/12`);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].body), { ...fields, time: "10:30" });
});

test("updateAppointment encodes the id in the URL", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: appointment() }));
  await appointmentRepo.updateAppointment("12?x=1", fields);
  assert.equal(calls[0].url, `${BASE}/appointments/12%3Fx%3D1`);
});

// ---- changeAppointmentStatus -----------------------------------------------------------------------------------

test("changeAppointmentStatus sends PATCH /appointments/:id/status with exactly { status } and returns the appointment", async () => {
  fakeBackend(() =>
    jsonResponse(200, {
      status: "ok",
      data: appointment({ status: "Confirmed" }),
    }),
  );
  const result = await appointmentRepo.changeAppointmentStatus(12, "Confirmed");
  assert.equal(result.status, "Confirmed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/appointments/12/status`);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].body), { status: "Confirmed" });
});

test("changeAppointmentStatus works for Cancelled too, and encodes the id", async () => {
  fakeBackend(() =>
    jsonResponse(200, {
      status: "ok",
      data: appointment({ status: "Cancelled" }),
    }),
  );
  await appointmentRepo.changeAppointmentStatus("12/x", "Cancelled");
  assert.equal(calls[0].url, `${BASE}/appointments/12%2Fx/status`);
  assert.deepEqual(JSON.parse(calls[0].body), { status: "Cancelled" });
});

// ---- Authorization on every call -------------------------------------------------------------------------------

test("every appointment call sends the saved token, and a different saved token is used when it changes", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: appointment() }));
  await appointmentRepo.getAppointmentById(12);
  await appointmentRepo.createAppointment(fields);
  await appointmentRepo.updateAppointment(12, fields);
  await appointmentRepo.changeAppointmentStatus(12, "Confirmed");
  for (const call of calls)
    assert.equal(call.headers.Authorization, "Bearer TOKEN-1", call.method);

  saveToken("TOKEN-2");
  await appointmentRepo.createAppointment(fields);
  await appointmentRepo.changeAppointmentStatus(12, "Cancelled");
  assert.equal(calls[4].headers.Authorization, "Bearer TOKEN-2");
  assert.equal(calls[5].headers.Authorization, "Bearer TOKEN-2");
});

// ---- Errors ----------------------------------------------------------------------------------------------------

const allCalls = [
  () => appointmentRepo.getAppointments(),
  () => appointmentRepo.getAppointmentById(12),
  () => appointmentRepo.createAppointment(fields),
  () => appointmentRepo.updateAppointment(12, fields),
  () => appointmentRepo.changeAppointmentStatus(12, "Confirmed"),
];

test("400 validation errors on create and update keep their status, message and field errors", async () => {
  const body = {
    status: "error",
    message: "Validation failed. Please check the fields.",
    errors: {
      date: "Date cannot be in the past.",
      serviceId: "This service is not available for booking.",
    },
  };
  for (const call of [
    () => appointmentRepo.createAppointment({}),
    () => appointmentRepo.updateAppointment(12, {}),
  ]) {
    fakeBackend(() => jsonResponse(400, body));
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.message === body.message &&
        error.errors.date === "Date cannot be in the past." &&
        error.errors.serviceId.includes("not available"),
    );
  }
});

test("403 keeps its status and message, on every call", async () => {
  for (const call of allCalls) {
    fakeBackend(() =>
      jsonResponse(403, {
        status: "error",
        message: "You do not have permission to do this.",
      }),
    );
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 403 &&
        error.message === "You do not have permission to do this.",
    );
  }
});

test("404 keeps its status and message", async () => {
  fakeBackend(() =>
    jsonResponse(404, {
      status: "error",
      message: "Appointment 99 was not found.",
    }),
  );
  for (const call of [
    () => appointmentRepo.getAppointmentById(99),
    () => appointmentRepo.updateAppointment(99, fields),
    () => appointmentRepo.changeAppointmentStatus(99, "Cancelled"),
  ]) {
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.message === "Appointment 99 was not found.",
    );
  }
});

test("409 (a time conflict or a status that cannot change) keeps its status and message", async () => {
  const conflict =
    "That time is not available. Please choose a different time.";
  for (const call of [
    () => appointmentRepo.createAppointment(fields),
    () => appointmentRepo.updateAppointment(12, fields),
  ]) {
    fakeBackend(() =>
      jsonResponse(409, { status: "error", message: conflict }),
    );
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.message === conflict,
    );
  }
  fakeBackend(() =>
    jsonResponse(409, {
      status: "error",
      message: "A Completed appointment cannot be changed to Cancelled.",
    }),
  );
  await assert.rejects(
    () => appointmentRepo.changeAppointmentStatus(12, "Cancelled"),
    (error) =>
      error instanceof ApiError &&
      error.status === 409 &&
      error.message.includes("Completed"),
  );
});

test("a 401 on an appointment call clears the saved token (the existing apiClient behavior)", async () => {
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Authentication required. Please log in.",
    }),
  );
  await assert.rejects(
    () => appointmentRepo.createAppointment(fields),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(getToken(), null);
});

test("when the server cannot be reached the error has status 0, on every call", async () => {
  fakeBackend(() => {
    throw new TypeError("fetch failed");
  });
  for (const call of allCalls) {
    await assert.rejects(
      call,
      (error) => error instanceof ApiError && error.status === 0,
    );
  }
});

// ---- Scope -----------------------------------------------------------------------------------------------------

test("there is no delete: the repository has exactly the five read/write functions", () => {
  assert.equal(appointmentRepo.deleteAppointment, undefined);
  assert.deepEqual(Object.keys(appointmentRepo).sort(), [
    "changeAppointmentStatus",
    "createAppointment",
    "getAppointmentById",
    "getAppointments",
    "updateAppointment",
  ]);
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

test("the real appointment repository depends only on the API client (no mock repository, no sample data)", async () => {
  await assertNoMockImports(["data/repositories/appointmentApiRepository.js"]);
  for (const file of ["data/repositories/appointmentApiRepository.js"]) {
    assert.deepEqual(
      await importedModulesOf(file),
      ["../api/apiClient.js"],
      file,
    ); // the real repositories use only the API client
  }
});
