// E3 FIXTURES (Batch C1): deterministic, TAGGED test rows. C1 only builds the plan and tests it against a fake handle.
// NOTHING here is run against MySQL in C1.
//
// "Deterministic": the same run context always produces exactly the same rows.
// "Tagged": every row carries the run's tag in its name, note or e-mail, so it can never be mistaken for real data, and
// the guarded handle (e3Db.js) refuses any row that does not.
// "Obviously fake": addresses end in @e3.invalid (never a real address), the password hash is a placeholder that is not a
// valid hash (nobody can log in with it), the phone number is all zeros.
//
// The plan is a list of rows in the order they must be inserted. A value like { ref: "owner-a" } means "the id of the
// row with that key", filled in when the earlier row has been inserted. The plan has 10 rows:
//   4 users, 2 customers (two different owners), 2 pets (one per owner), 1 service, 1 appointment.
import {
  taggedName,
  taggedEmail,
  taggedNote,
  createDateWindow,
} from "./runContext.js";

// Not a bcrypt hash and not any usable hash. Later batches that need a real login pass their own hash.
export const PLACEHOLDER_PASSWORD_HASH = "E3-PLACEHOLDER-NOT-A-LOGIN";

const ref = (key) => Object.freeze({ ref: key });

export function buildFixturePlan(
  run,
  {
    window = createDateWindow(run),
    passwordHash = PLACEHOLDER_PASSWORD_HASH,
  } = {},
) {
  const user = (key, role, label) => ({
    key,
    table: "users",
    values: {
      email: taggedEmail(run, key),
      password_hash: passwordHash,
      role,
      full_name: taggedName(run, label),
      is_active: 1,
    },
  });
  const customer = (key, userKey, label) => ({
    key,
    table: "customers",
    values: {
      user_id: ref(userKey),
      first_name: taggedName(run, label),
      last_name: "E3 Fixture",
      contact_number: "0000000000",
      email: taggedEmail(run, `${key}-contact`),
      address: "E3 test fixture, not a real address",
    },
  });
  const pet = (key, customerKey, label) => ({
    key,
    table: "pets",
    values: {
      customer_id: ref(customerKey),
      name: taggedName(run, label),
      species: "Dog",
      breed: "E3 Test Breed",
      sex: "Male",
    },
  });

  return [
    user("admin", "admin", "Admin"),
    user("staff", "staff", "Staff"),
    user("owner-a", "customer", "Owner A"),
    user("owner-b", "customer", "Owner B"),
    customer("customer-a", "owner-a", "Customer A"),
    customer("customer-b", "owner-b", "Customer B"),
    pet("pet-a", "customer-a", "Pet A"),
    pet("pet-b", "customer-b", "Pet B"),
    {
      key: "service",
      table: "services",
      values: {
        name: taggedName(run, "Service"),
        description: "E3 test service, not a real service",
        price: 100,
        duration_minutes: 60,
        is_active: 1,
      },
    },
    {
      key: "appointment-a",
      table: "appointments",
      values: {
        pet_id: ref("pet-a"),
        customer_id: ref("customer-a"),
        service_id: ref("service"),
        price: 100,
        duration_minutes: 60,
        appointment_date: window.dateAt(0),
        start_time: "09:00:00",
        notes: taggedNote(run),
        status: "Pending",
      },
    },
  ];
}

// Replaces { ref: "key" } by the id that was inserted for that key. Throws if the key is unknown (a plan mistake).
function resolveValues(values, ids) {
  const resolved = {};
  for (const [column, value] of Object.entries(values)) {
    if (value !== null && typeof value === "object") {
      if (!Object.prototype.hasOwnProperty.call(ids, value.ref))
        throw new Error(
          `The fixture plan points to "${String(value.ref).slice(0, 30)}", which has not been inserted yet.`,
        );
      resolved[column] = ids[value.ref];
    } else {
      resolved[column] = value;
    }
  }
  return resolved;
}

// Inserts the plan, in order, through a guarded handle (e3Db.js). Returns { key: id }.
// The handle decides whether the rows are rolled back or kept; this function never commits anything itself.
export async function createFixtures(db, plan) {
  const ids = {};
  for (const item of plan) {
    ids[item.key] = await db.insert(
      item.table,
      resolveValues(item.values, ids),
    );
  }
  return ids;
}

// A short description for reports: how many rows of each table the plan inserts.
export function describeFixturePlan(plan) {
  const counts = {};
  for (const item of plan) counts[item.table] = (counts[item.table] ?? 0) + 1;
  return counts;
}
