// BUSINESS LAYER: which role may open which page. This is the ONLY place that lists the access rules,
// so the sidebar (what you see) and the route guard (what you may open) can never disagree.
//
// The three roles are the ones the backend and the database use: "admin", "staff" and "customer".
// These rules only decide what the SCREEN shows. The backend still checks every request itself,
// so hiding a page here is a convenience, never the security.
export const ROLES = ["admin", "staff", "customer"];

// path -> the roles that may open it.
// Customer pages (their own pets, appointments, ...) are added here as they are built:
// until then a customer has the dashboard, the profile page and their own pets.
// (The backend decides WHICH pets a customer may see and change: only their own.)
const PAGE_ACCESS = {
  "/dashboard": ["admin", "staff", "customer"],
  "/profile": ["admin", "staff", "customer"],
  "/appointments": ["admin", "staff"],
  "/pets": ["admin", "staff", "customer"],
  "/customers": ["admin", "staff"],
  "/services": ["admin", "staff"],
  "/transactions": ["admin", "staff"],
  "/analytics": ["admin"],
};

export function isKnownRole(role) {
  return ROLES.includes(role);
}

// True when this role may open this page. Unknown roles and unknown pages are refused.
export function canAccess(role, path) {
  return isKnownRole(role) && (PAGE_ACCESS[path] ?? []).includes(role);
}

// Where a user lands after logging in, and where "back to start" goes.
export function homePathFor(role) {
  return isKnownRole(role) ? "/dashboard" : "/login";
}

// Used in the header under the user's name.
export function roleLabel(role) {
  return (
    { admin: "Administrator", staff: "Staff", customer: "Customer" }[role] ??
    "User"
  );
}
