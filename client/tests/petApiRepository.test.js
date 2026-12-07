// Tests the Batch 2C-1 data layer additions in petApiRepository (getPetById, createPet, updatePet)
// against a FAKE backend. Nothing here uses the real server, the real database or a browser.
// (The existing getPets tests live in customerApiRepository.test.js and are not repeated here.)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/data/api/apiClient.js";
import {
  saveToken,
  clearToken,
  getToken,
} from "../src/data/storage/tokenStorage.js";
import * as petRepo from "../src/data/repositories/petApiRepository.js";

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

const pet = (extra = {}) => ({
  id: 7,
  customerId: 4,
  name: "Mochi",
  species: "Dog",
  breed: "Shih Tzu",
  birthDate: "2024-03-15",
  sex: "Female",
  notes: "",
  ...extra,
});
const fields = {
  customerId: 4,
  name: "Mochi",
  species: "Dog",
  breed: "Shih Tzu",
  birthDate: "2024-03-15",
  sex: "Female",
  notes: "Friendly",
};

beforeEach(() => {
  globalThis.localStorage = undefined;
  clearToken();
  saveToken("TOKEN-1");
});

// ---- getPetById ------------------------------------------------------------------------------------------------

test("getPetById reads GET /pets/:id with the token and returns the pet", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: pet() }));
  const result = await petRepo.getPetById(7);
  assert.deepEqual(result, pet());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/pets/7`);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].body, undefined);
});

test("getPetById encodes the id so it cannot change the URL path", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: pet() }));
  await petRepo.getPetById("7/../customers");
  assert.equal(calls[0].url, `${BASE}/pets/7%2F..%2Fcustomers`);
});

// ---- createPet -------------------------------------------------------------------------------------------------

test("createPet sends POST /pets with the token and the fields as the JSON body, and returns the new pet", async () => {
  fakeBackend(() =>
    jsonResponse(201, { status: "ok", data: pet({ notes: "Friendly" }) }),
  );
  const result = await petRepo.createPet(fields);
  assert.deepEqual(result, pet({ notes: "Friendly" }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/pets`);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].body), fields);
});

test("createPet sends empty birthDate and notes as they are (the backend treats them as 'not given')", async () => {
  fakeBackend(() =>
    jsonResponse(201, {
      status: "ok",
      data: pet({ birthDate: "", notes: "" }),
    }),
  );
  await petRepo.createPet({ ...fields, birthDate: "", notes: "" });
  const body = JSON.parse(calls[0].body);
  assert.equal(body.birthDate, "");
  assert.equal(body.notes, "");
});

// ---- updatePet -------------------------------------------------------------------------------------------------

test("updatePet sends PUT /pets/:id with the token and the fields as the JSON body, and returns the pet", async () => {
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", data: pet({ name: "Mochi II" }) }),
  );
  const result = await petRepo.updatePet(7, { ...fields, name: "Mochi II" });
  assert.equal(result.name, "Mochi II");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/pets/7`);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].headers.Authorization, "Bearer TOKEN-1");
  assert.equal(calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].body), { ...fields, name: "Mochi II" });
});

test("updatePet encodes the id in the URL", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: pet() }));
  await petRepo.updatePet("7?x=1", fields);
  assert.equal(calls[0].url, `${BASE}/pets/7%3Fx%3D1`);
});

// ---- Authorization on every call ---------------------------------------------------------------------------------

test("every pet call sends the saved token, and a different saved token is used when it changes", async () => {
  fakeBackend(() => jsonResponse(200, { status: "ok", data: pet() }));
  await petRepo.getPetById(7);
  await petRepo.createPet(fields);
  await petRepo.updatePet(7, fields);
  for (const call of calls)
    assert.equal(call.headers.Authorization, "Bearer TOKEN-1", call.method);

  saveToken("TOKEN-2");
  await petRepo.createPet(fields);
  await petRepo.updatePet(7, fields);
  assert.equal(calls[3].headers.Authorization, "Bearer TOKEN-2");
  assert.equal(calls[4].headers.Authorization, "Bearer TOKEN-2");
});

// ---- Errors ------------------------------------------------------------------------------------------------------

test("400 validation errors on create and update keep their status, message and field errors", async () => {
  const body = {
    status: "error",
    message: "Validation failed. Please check the fields.",
    errors: {
      name: "Pet name is required.",
      species: "Species must be one of: Dog, Cat, Other.",
    },
  };
  for (const call of [
    () => petRepo.createPet({}),
    () => petRepo.updatePet(7, {}),
  ]) {
    fakeBackend(() => jsonResponse(400, body));
    await assert.rejects(
      call,
      (error) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.message === body.message &&
        error.errors.name === "Pet name is required." &&
        error.errors.species.includes("Dog"),
    );
  }
});

test("403 (a customer using someone else's pet or owner) keeps its status and message", async () => {
  for (const call of [
    () => petRepo.getPetById(9),
    () => petRepo.createPet(fields),
    () => petRepo.updatePet(9, fields),
  ]) {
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

test("404 (pet or owner not found) keeps its status and message", async () => {
  fakeBackend(() =>
    jsonResponse(404, { status: "error", message: "Pet 99 was not found." }),
  );
  await assert.rejects(
    () => petRepo.getPetById(99),
    (error) =>
      error instanceof ApiError &&
      error.status === 404 &&
      error.message === "Pet 99 was not found.",
  );
  await assert.rejects(
    () => petRepo.updatePet(99, fields),
    (error) => error instanceof ApiError && error.status === 404,
  );
});

test("a 401 on a pet call clears the saved token (the existing apiClient behavior)", async () => {
  fakeBackend(() =>
    jsonResponse(401, {
      status: "error",
      message: "Authentication required. Please log in.",
    }),
  );
  await assert.rejects(
    () => petRepo.createPet(fields),
    (error) => error instanceof ApiError && error.status === 401,
  );
  assert.equal(getToken(), null);
});

test("when the server cannot be reached the error has status 0, on every call", async () => {
  fakeBackend(() => {
    throw new TypeError("fetch failed");
  });
  for (const call of [
    () => petRepo.getPetById(7),
    () => petRepo.createPet(fields),
    () => petRepo.updatePet(7, fields),
  ]) {
    await assert.rejects(
      call,
      (error) => error instanceof ApiError && error.status === 0,
    );
  }
});

// ---- Scope -------------------------------------------------------------------------------------------------------

test("there is no delete: the repository has exactly the four read/write functions, and getPets still works", async () => {
  assert.equal(petRepo.deletePet, undefined);
  assert.deepEqual(Object.keys(petRepo).sort(), [
    "createPet",
    "getPetById",
    "getPets",
    "updatePet",
  ]);
  fakeBackend(() =>
    jsonResponse(200, { status: "ok", count: 1, data: [pet()] }),
  );
  assert.deepEqual(await petRepo.getPets(), [pet()]);
  assert.equal(calls[0].url, `${BASE}/pets`);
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

test("the real pet repository depends only on the API client (no mock repository, no sample data)", async () => {
  await assertNoMockImports(["data/repositories/petApiRepository.js"]);
  for (const file of ["data/repositories/petApiRepository.js"]) {
    assert.deepEqual(
      await importedModulesOf(file),
      ["../api/apiClient.js"],
      file,
    ); // the real repositories use only the API client
  }
});
