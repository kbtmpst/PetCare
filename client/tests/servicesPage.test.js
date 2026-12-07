// SOURCE-LEVEL guard tests for the Services page (Batch 2A, piece 3).
// IMPORTANT: these tests only READ the source text of the page and its components. They do NOT render React and do NOT
// click anything (there is no browser or React test setup in this project). They guard the rules we agreed on, so
// that a later edit cannot quietly bring back delete buttons, the mock service module or staff write buttons.
// The real behaviour of the page still has to be checked by hand in the browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (path) =>
  readFileSync(new URL(`../src/presentation/${path}`, import.meta.url), "utf8");
const page = read("pages/Services.jsx");
const table = read("components/services/ServiceTable.jsx");
const details = read("components/services/ServiceDetailsModal.jsx");
const serviceFiles = {
  "Services.jsx": page,
  "ServiceTable.jsx": table,
  "ServiceDetailsModal.jsx": details,
};

test("the page uses the API-backed business service, not the mock one", () => {
  assert.match(page, /business\/services\/serviceApiService\.js/);
  assert.doesNotMatch(page, /business\/services\/serviceService\.js/);
  assert.doesNotMatch(page, /data\/repositories\//); // the page never talks to the data layer directly
});

test("no delete UI or delete logic is left in the Services page or its components", () => {
  for (const [name, source] of Object.entries(serviceFiles)) {
    assert.doesNotMatch(
      source,
      /Trash2|onDelete|deleteService|checkServiceDeletion|deleteTarget|blockedMessage|MessageDialog|danger-outline/,
      name,
    );
    assert.doesNotMatch(source, /Delete/, name);
  }
});

test("Add, Edit and status controls are only shown when canManage is true", () => {
  // Add button
  assert.match(page, /\{canManage && \(\s*<Button onClick=\{openNewForm\}/);
  // The form and the confirm dialog are only mounted for managers
  assert.match(page, /canManage && showForm/);
  assert.match(page, /canManage && statusTarget/);
  // Table: Edit and toggle live inside a canManage block, View does not
  const viewAt = table.indexOf("View ${service.name}");
  const gateAt = table.indexOf("{canManage && (");
  const editAt = table.indexOf("Edit ${service.name}");
  const toggleAt = table.indexOf("onToggleStatus(service)");
  assert.ok(
    viewAt > 0 && gateAt > viewAt && editAt > gateAt && toggleAt > gateAt,
  );
  // Details: Edit and toggle buttons are inside a canManage block
  const dGate = details.indexOf("{canManage && (");
  assert.ok(
    dGate > 0 &&
      details.indexOf("onEdit(service)") > dGate &&
      details.indexOf("onToggleStatus(service)") > dGate,
  );
});

test("canManage comes from the logged-in role through the business layer", () => {
  assert.match(page, /useAuth\(\)/);
  assert.match(page, /canManageServices\(role\)/);
});

test("the role is passed to every write call", () => {
  assert.match(page, /updateService\(editingService\.id, form, role\)/);
  assert.match(page, /createService\(form, role\)/);
  assert.match(page, /setServiceStatus\(service\.id, newStatus, role\)/);
});

test("the list is reloaded after create, edit and status change", () => {
  assert.ok((page.match(/refreshAfterChange\(/g) ?? []).length >= 3); // definition + save + status change
  assert.match(page, /setServices\(await getServiceList\(\)\)/);
});

test("loading, error with retry, saving and empty states are present", () => {
  assert.match(page, /Loading services/);
  assert.match(page, /Try again/);
  assert.match(page, /onClick=\{loadServices\}/);
  assert.match(page, /changingStatus/);
  assert.match(page, /No services have been added yet/); // staff empty state
  assert.match(page, /Click “Add Service”/); // admin empty state
  assert.match(
    read("components/services/ServiceFormModal.jsx"),
    /Saving\.\.\./,
  );
});

test("only the Services page uses the service table and details components", () => {
  const found = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (
        /\.jsx?$/.test(entry) &&
        /ServiceTable|ServiceDetailsModal/.test(readFileSync(full, "utf8"))
      )
        found.push(entry);
    }
  })(fileURLToPath(new URL("../src", import.meta.url)));
  assert.deepEqual(found.sort(), [
    "ServiceDetailsModal.jsx",
    "ServiceTable.jsx",
    "Services.jsx",
  ]);
});
