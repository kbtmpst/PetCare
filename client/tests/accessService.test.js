import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROLES,
  canAccess,
  homePathFor,
  isKnownRole,
  roleLabel,
} from "../src/business/services/accessService.js";

const ALL_PAGES = [
  "/dashboard",
  "/profile",
  "/appointments",
  "/pets",
  "/customers",
  "/services",
  "/transactions",
  "/analytics",
];

test("the roles are exactly the ones the backend uses", () => {
  assert.deepEqual(ROLES, ["admin", "staff", "customer"]);
});

test("admin may open every page", () => {
  for (const page of ALL_PAGES)
    assert.equal(canAccess("admin", page), true, page);
});

test("staff may open everything except analytics", () => {
  for (const page of ALL_PAGES)
    assert.equal(canAccess("staff", page), page !== "/analytics", page);
});

test("customer may open the dashboard, the profile and their own pets, and nothing else for now", () => {
  const allowed = ["/dashboard", "/profile", "/pets"];
  for (const page of ALL_PAGES)
    assert.equal(canAccess("customer", page), allowed.includes(page), page);
});

test("customer is still refused the staff pages", () => {
  for (const page of [
    "/customers",
    "/appointments",
    "/services",
    "/transactions",
    "/analytics",
  ]) {
    assert.equal(canAccess("customer", page), false, page);
  }
});

test("opening /pets to customers did not change who else may open it", () => {
  assert.equal(canAccess("admin", "/pets"), true);
  assert.equal(canAccess("staff", "/pets"), true);
  assert.equal(canAccess("root", "/pets"), false);
  assert.equal(canAccess(undefined, "/pets"), false);
});

test("unknown roles, missing roles and unknown pages are refused", () => {
  for (const role of ["root", "Admin", "", undefined, null, "owner"]) {
    for (const page of ALL_PAGES)
      assert.equal(canAccess(role, page), false, `${role} ${page}`);
    assert.equal(isKnownRole(role), false);
    assert.equal(homePathFor(role), "/login");
  }
  assert.equal(canAccess("admin", "/secret"), false);
  assert.equal(canAccess("admin", undefined), false);
});

test("every known role starts on the dashboard, and has a label", () => {
  for (const role of ROLES) {
    assert.equal(homePathFor(role), "/dashboard");
    assert.notEqual(roleLabel(role), "User");
  }
});
