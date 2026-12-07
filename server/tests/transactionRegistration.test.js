// Tests that the Transactions routes are REGISTERED in routes/index.js, and registered correctly.
//
// Part 1 reads routes/index.js as TEXT. It needs no Express and no MySQL, so it always runs.
// Part 2 loads the real routes/index.js and looks inside the real Express router. It needs express and mysql2
// (and server/.env), so it is SKIPPED where they cannot load (for example in Claude's sandbox).
// Neither part starts a server or sends a request. Real requests are the E3 checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const indexSource = readFileSync(
  new URL("../src/routes/index.js", import.meta.url),
  "utf8",
);
const codeLines = indexSource
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => !line.startsWith("//"));

// ---------------------------------------------------------------------------
// Part 1: the text of routes/index.js (always runs)
// ---------------------------------------------------------------------------

test("routes/index.js imports the transaction routes exactly once", () => {
  const imports = codeLines.filter(
    (line) => line.startsWith("import ") && line.includes("transactionRoutes"),
  );
  assert.deepEqual(imports, [
    'import transactionRoutes from "./transactionRoutes.js";',
  ]);
});

test("routes/index.js mounts the transaction routes at /transactions exactly once", () => {
  const mounts = codeLines.filter(
    (line) =>
      line.startsWith("router.use(") && line.includes("transactionRoutes"),
  );
  assert.deepEqual(mounts, ['router.use("/transactions", transactionRoutes);']);
});

test("the earlier route groups are still imported and mounted at their own paths (nothing removed or renamed)", () => {
  const expected = [
    ["healthRoutes", "/health"],
    ["serviceRoutes", "/services"],
    ["customerRoutes", "/customers"],
    ["petRoutes", "/pets"],
    ["appointmentRoutes", "/appointments"],
    ["authRoutes", "/auth"],
  ];
  for (const [name, path] of expected) {
    assert.ok(
      codeLines.includes(`router.use("${path}", ${name});`),
      `${name} mount`,
    );
    assert.ok(
      codeLines.some(
        (line) => line.startsWith("import ") && line.includes(name),
      ),
      `${name} import`,
    );
  }
});

test("there is no other mount for /transactions and nothing is mounted at the root", () => {
  const mounts = codeLines.filter((line) => line.startsWith("router.use("));
  assert.equal(
    mounts.filter((line) => line.includes('"/transactions"')).length,
    1,
  );
  assert.ok(
    mounts.every((line) =>
      /^router\.use\("\/[a-z]+", [A-Za-z]+\);$/.test(line),
    ),
  );
});

// ---------------------------------------------------------------------------
// Part 2: the real Express router (skipped when express or mysql2 cannot load)
// ---------------------------------------------------------------------------

let loaded = null;
try {
  const routes = (await import("../src/routes/index.js")).default;
  const transactionRoutes = (await import("../src/routes/transactionRoutes.js"))
    .default;
  loaded = { routes, transactionRoutes };
} catch {
  loaded = null; // express, mysql2 or the environment settings are not available in this environment
}
const skip =
  loaded === null
    ? "express / mysql2 / server/.env cannot be loaded here"
    : false;

test(
  "the real /api router contains the real transaction router exactly once",
  { skip },
  () => {
    const layers = loaded.routes.stack.filter(
      (layer) => layer.handle === loaded.transactionRoutes,
    );
    assert.equal(layers.length, 1);
  },
);

test(
  "the transaction router starts with the login check and has exactly the 4 transaction endpoints",
  { skip },
  () => {
    const stack = loaded.transactionRoutes.stack;
    assert.equal(
      stack[0].route,
      undefined,
      "the first layer is router.use(authenticate), not an endpoint",
    );
    const endpoints = stack
      .filter((layer) => layer.route)
      .map((layer) => {
        const methods = Object.keys(layer.route.methods).filter(
          (method) => layer.route.methods[method],
        );
        return `${methods.join(",").toUpperCase()} ${layer.route.path}`;
      });
    assert.deepEqual(endpoints, [
      "GET /",
      "GET /:id",
      "PATCH /:id/pay",
      "PATCH /:id/refund",
    ]);
  },
);
