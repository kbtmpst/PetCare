import "./helpers/requireE3Runner.js";
// E3 TIER 1 TESTS (Batch C2): real MySQL, ONLY the test database petcare_test, ONLY inside transactions that are ALWAYS
// rolled back. Nothing these tests insert is kept. (The runner re-reads every inserted id after the rollback and stops the
// whole run if any row is still there.)
//
// These tests only run through `node e3/run.js --run`. This file lists what to check; e3Db.js decides how it may be sent.
//
// What is checked:
//   engine-innodb                 the six tables use InnoDB (so the rollback can be trusted)
//   fixtures-relationships        the fixture rows insert and point to each other correctly
//   foreign-keys-metadata         the expected foreign keys exist (their existence, not a provoked violation)
//   trigger-valid-owner           trg_appointments_owner_insert accepts a pet booked for its own owner
//   trigger-rejects-wrong-owner   ... and rejects a pet booked for ANOTHER customer with SQLSTATE 45000
//   check-transactions-valid      the documented payment rule accepts valid Pending and Paid rows
//   check-transactions-rejected   ... and the CHECK constraint rejects invalid combinations
//   rollback-removes-rows         rolled-back rows are really gone, including after a failing test body
// Not here (deferred): the UPDATE trigger, conflicts, HTTP tests. C1's handle can only SELECT and INSERT.
import assert from "node:assert/strict";
import { runRolledBack } from "./helpers/e3Db.js";
import { E3_TABLES } from "./helpers/dbGate.js";
import { buildFixturePlan, createFixtures } from "./helpers/fixtures.js";
import { taggedName, taggedEmail, taggedNote } from "./helpers/runContext.js";

const inScope = (ctx, work) =>
  runRolledBack(
    { connection: ctx.connection, run: ctx.run, window: ctx.window },
    work,
  );
const marks = (list) => list.map(() => "?").join(", ");
const T = (table) => `\`petcare_test\`.\`${table}\``;

// A safe description of a database error for failure messages: the code and SQLSTATE only (never the SQL or values).
const describe = (error) =>
  `${error?.name ?? "Error"} (code: ${error?.code ?? "none"}, sqlState: ${error?.sqlState ?? "none"})`;

// Runs an insert that MUST be refused BY MYSQL. A refusal by our own guard (E3DbError) does not count: it has no sqlState.
async function expectMysqlRejection(insert, what) {
  let caught;
  try {
    await insert();
  } catch (error) {
    caught = error;
  }
  assert.ok(
    caught !== undefined,
    `${what}: the insert was ACCEPTED, but MySQL should have refused it.`,
  );
  assert.ok(
    typeof caught.sqlState === "string" && caught.sqlState !== "",
    `${what}: the insert was stopped, but not by MySQL (${describe(caught)}).`,
  );
  return caught;
}

// Two customers (A and B), one pet for each, and one service. Returns their ids.
async function insertBase(db, ctx) {
  const ids = {};
  ids.customerA = await db.insert("customers", {
    first_name: taggedName(ctx.run, "Customer A"),
    last_name: "E3 Fixture",
    contact_number: "0000000000",
    email: taggedEmail(ctx.run, "customer-a"),
  });
  ids.customerB = await db.insert("customers", {
    first_name: taggedName(ctx.run, "Customer B"),
    last_name: "E3 Fixture",
    contact_number: "0000000000",
    email: taggedEmail(ctx.run, "customer-b"),
  });
  ids.petA = await db.insert("pets", {
    customer_id: ids.customerA,
    name: taggedName(ctx.run, "Pet A"),
    species: "Dog",
    breed: "E3 Test Breed",
    sex: "Male",
  });
  ids.petB = await db.insert("pets", {
    customer_id: ids.customerB,
    name: taggedName(ctx.run, "Pet B"),
    species: "Dog",
    breed: "E3 Test Breed",
    sex: "Male",
  });
  ids.service = await db.insert("services", {
    name: taggedName(ctx.run, "Service"),
    price: 100,
    duration_minutes: 60,
    is_active: 1,
  });
  return ids;
}

const appointmentRow = (ctx, ids, { pet, customer, day = 0 }) => ({
  pet_id: pet,
  customer_id: customer,
  service_id: ids.service,
  price: 100,
  duration_minutes: 60,
  appointment_date: ctx.window.dateAt(day),
  start_time: "09:00:00",
  notes: taggedNote(ctx.run),
  status: "Pending",
});

const paymentRow = (ctx, appointmentId, day, { method, status, paidDate }) => ({
  appointment_id: appointmentId,
  service_name: taggedName(ctx.run, "Service"),
  amount: 100,
  payment_method: method,
  status,
  transaction_date: ctx.window.dateAt(day),
  paid_date: paidDate,
});

const count = async (db, sql, params) =>
  Number((await db.select(sql, params))[0]?.n);

export function register(registry) {
  registry.define({
    id: "tier1.engine-innodb",
    title: "The six tables use InnoDB, so a rollback can be trusted",
    tier: "rolled-back",
    requires: ["db"],
    run: async (ctx) => {
      assert.ok(ctx.engines, "the runner did not provide the engine check");
      assert.equal(ctx.engines.ok, true, ctx.engines.problems.join(" "));
    },
  });

  registry.define({
    id: "tier1.fixtures-relationships",
    title: "The 10 fixture rows insert and their links read back correctly",
    tier: "rolled-back",
    requires: ["db", "rollback-safe"],
    run: (ctx) =>
      inScope(ctx, async (db) => {
        const ids = await createFixtures(
          db,
          buildFixturePlan(ctx.run, { window: ctx.window }),
        );
        assert.equal(Object.keys(ids).length, 10);

        // every inserted row is visible inside the transaction
        for (const table of E3_TABLES) {
          const inserted = db.ids(table);
          if (inserted.length === 0) continue;
          assert.equal(
            await count(
              db,
              `SELECT COUNT(*) AS n FROM ${T(table)} WHERE id IN (${marks(inserted)})`,
              inserted,
            ),
            inserted.length,
            table,
          );
        }

        const [appointment] = await db.select(
          `SELECT pet_id, customer_id, service_id FROM ${T("appointments")} WHERE id = ?`,
          [ids["appointment-a"]],
        );
        assert.deepEqual(
          [
            Number(appointment.pet_id),
            Number(appointment.customer_id),
            Number(appointment.service_id),
          ],
          [ids["pet-a"], ids["customer-a"], ids.service],
        );

        const pets = await db.select(
          `SELECT id, customer_id FROM ${T("pets")} WHERE id IN (?, ?)`,
          [ids["pet-a"], ids["pet-b"]],
        );
        const ownerOf = Object.fromEntries(
          pets.map((p) => [Number(p.id), Number(p.customer_id)]),
        );
        assert.equal(ownerOf[ids["pet-a"]], ids["customer-a"]);
        assert.equal(ownerOf[ids["pet-b"]], ids["customer-b"]);

        const customers = await db.select(
          `SELECT id, user_id FROM ${T("customers")} WHERE id IN (?, ?)`,
          [ids["customer-a"], ids["customer-b"]],
        );
        const accountOf = Object.fromEntries(
          customers.map((c) => [Number(c.id), Number(c.user_id)]),
        );
        assert.equal(accountOf[ids["customer-a"]], ids["owner-a"]);
        assert.equal(accountOf[ids["customer-b"]], ids["owner-b"]);
      }),
  });

  registry.define({
    id: "tier1.foreign-keys-metadata",
    title:
      "The expected foreign keys exist between the tables (their existence; a violation is not provoked)",
    tier: "rolled-back",
    requires: ["db"],
    run: (ctx) =>
      inScope(ctx, async (db) => {
        const rows = await db.select(
          "SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE " +
            "WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL",
          ["petcare_test", "petcare_test"],
        );
        const found = new Set(
          rows.map(
            (r) =>
              `${r.TABLE_NAME}.${r.COLUMN_NAME}->${r.REFERENCED_TABLE_NAME}`,
          ),
        );
        const expected = [
          "customers.user_id->users",
          "pets.customer_id->customers",
          "appointments.pet_id->pets",
          "appointments.customer_id->customers",
          "appointments.service_id->services",
          "transactions.appointment_id->appointments",
        ];
        const missing = expected.filter((e) => !found.has(e));
        assert.deepEqual(
          missing,
          [],
          `missing foreign key(s): ${missing.join(", ")}`,
        );
      }),
  });

  registry.define({
    id: "tier1.trigger-valid-owner",
    title:
      "trg_appointments_owner_insert accepts a pet booked for its own owner",
    tier: "rolled-back",
    requires: ["db", "rollback-safe"],
    run: (ctx) =>
      inScope(ctx, async (db) => {
        const ids = await insertBase(db, ctx);
        const appointmentId = await db.insert(
          "appointments",
          appointmentRow(ctx, ids, { pet: ids.petA, customer: ids.customerA }),
        );
        assert.ok(Number.isSafeInteger(appointmentId) && appointmentId > 0);
        const [row] = await db.select(
          `SELECT pet_id, customer_id FROM ${T("appointments")} WHERE id = ?`,
          [appointmentId],
        );
        assert.deepEqual(
          [Number(row.pet_id), Number(row.customer_id)],
          [ids.petA, ids.customerA],
        );
      }),
  });

  registry.define({
    id: "tier1.trigger-rejects-wrong-owner",
    title:
      "trg_appointments_owner_insert rejects a pet booked for ANOTHER customer (SQLSTATE 45000)",
    tier: "rolled-back",
    requires: ["db", "rollback-safe"],
    run: (ctx) =>
      inScope(ctx, async (db) => {
        const ids = await insertBase(db, ctx);
        const error = await expectMysqlRejection(
          () =>
            db.insert(
              "appointments",
              appointmentRow(ctx, ids, {
                pet: ids.petA,
                customer: ids.customerB,
              }),
            ),
          "wrong owner",
        );
        assert.equal(
          error.sqlState,
          "45000",
          `wrong SQLSTATE: ${describe(error)}`,
        );
        // the refused row must not exist
        assert.equal(
          await count(
            db,
            `SELECT COUNT(*) AS n FROM ${T("appointments")} WHERE notes = ?`,
            [taggedNote(ctx.run)],
          ),
          0,
        );
      }),
  });

  registry.define({
    id: "tier1.check-transactions-valid",
    title:
      "The payment rule (Pending has no method or paid date; Paid has both) accepts valid rows",
    tier: "rolled-back",
    requires: ["db", "rollback-safe"],
    run: (ctx) =>
      inScope(ctx, async (db) => {
        const ids = await insertBase(db, ctx);
        const pending = await db.insert(
          "appointments",
          appointmentRow(ctx, ids, {
            pet: ids.petA,
            customer: ids.customerA,
            day: 0,
          }),
        );
        const paid = await db.insert(
          "appointments",
          appointmentRow(ctx, ids, {
            pet: ids.petA,
            customer: ids.customerA,
            day: 1,
          }),
        );
        await db.insert(
          "transactions",
          paymentRow(ctx, pending, 0, {
            method: null,
            status: "Pending",
            paidDate: null,
          }),
        );
        await db.insert(
          "transactions",
          paymentRow(ctx, paid, 1, {
            method: "Cash",
            status: "Paid",
            paidDate: ctx.window.dateAt(1),
          }),
        );
        assert.equal(
          await count(
            db,
            `SELECT COUNT(*) AS n FROM ${T("transactions")} WHERE appointment_id IN (?, ?)`,
            [pending, paid],
          ),
          2,
        );
      }),
  });

  registry.define({
    id: "tier1.check-transactions-rejected",
    title:
      "The CHECK constraint rejects invalid payment combinations (error 3819)",
    tier: "rolled-back",
    requires: ["db", "rollback-safe"],
    run: (ctx) =>
      inScope(ctx, async (db) => {
        const ids = await insertBase(db, ctx);
        const cases = [
          {
            name: "Pending with a payment method",
            row: { method: "Cash", status: "Pending", paidDate: null },
          },
          {
            name: "Paid without a payment method",
            row: {
              method: null,
              status: "Paid",
              paidDate: ctx.window.dateAt(0),
            },
          },
          {
            name: "Paid without a paid date",
            row: { method: "GCash", status: "Paid", paidDate: null },
          },
        ];
        for (const [index, item] of cases.entries()) {
          const appointmentId = await db.insert(
            "appointments",
            appointmentRow(ctx, ids, {
              pet: ids.petA,
              customer: ids.customerA,
              day: index,
            }),
          );
          const error = await expectMysqlRejection(
            () =>
              db.insert(
                "transactions",
                paymentRow(ctx, appointmentId, index, item.row),
              ),
            item.name,
          );
          assert.ok(
            error.errno === 3819 ||
              error.code === "ER_CHECK_CONSTRAINT_VIOLATED",
            `${item.name}: refused, but not by the CHECK constraint (${describe(error)})`,
          );
          assert.equal(
            await count(
              db,
              `SELECT COUNT(*) AS n FROM ${T("transactions")} WHERE appointment_id = ?`,
              [appointmentId],
            ),
            0,
            `${item.name}: a row exists`,
          );
        }
      }),
  });

  registry.define({
    id: "tier1.rollback-removes-rows",
    title:
      "Rolled-back rows are gone afterwards, also when the test body fails, and COMMIT is refused",
    tier: "rolled-back",
    requires: ["db", "rollback-safe"],
    run: async (ctx) => {
      // 1. insert the fixtures, check they are visible inside, then let the scope roll back
      const inserted = await inScope(ctx, async (db) => {
        await createFixtures(
          db,
          buildFixturePlan(ctx.run, { window: ctx.window }),
        );
        await assert.rejects(db.commit(), /COMMIT is not allowed/);
        const idsByTable = Object.fromEntries(
          E3_TABLES.map((t) => [t, db.ids(t)]),
        );
        const total = Object.values(idsByTable).reduce(
          (sum, list) => sum + list.length,
          0,
        );
        assert.equal(total, 10);
        return idsByTable;
      });

      // 2. a test body that fails after inserting must also be rolled back (and its own error must come out)
      const probeName = taggedName(ctx.run, "Rollback Probe");
      await assert.rejects(
        inScope(ctx, async (db) => {
          await db.insert("services", {
            name: probeName,
            price: 100,
            duration_minutes: 60,
          });
          throw new Error("deliberate failure inside the scope");
        }),
        /deliberate failure inside the scope/,
      );

      // 3. a fresh read afterwards: none of it exists, by id and by tag
      await inScope(ctx, async (db) => {
        for (const table of E3_TABLES) {
          const list = inserted[table];
          if (list.length === 0) continue;
          assert.equal(
            await count(
              db,
              `SELECT COUNT(*) AS n FROM ${T(table)} WHERE id IN (${marks(list)})`,
              list,
            ),
            0,
            `${table} rows are still there by id`,
          );
        }
        const tagged = [
          ["users", "email", `${ctx.run.runId}-%@e3.invalid`],
          ["customers", "email", `${ctx.run.runId}-%@e3.invalid`],
          ["pets", "name", `${ctx.run.tag} %`],
          ["services", "name", `${ctx.run.tag} %`],
          ["appointments", "notes", `${ctx.run.tag}%`],
        ];
        for (const [table, column, pattern] of tagged) {
          assert.equal(
            await count(
              db,
              `SELECT COUNT(*) AS n FROM ${T(table)} WHERE ${column} LIKE ?`,
              [pattern],
            ),
            0,
            `${table} still has rows with this run's tag`,
          );
        }
        assert.equal(
          await count(
            db,
            `SELECT COUNT(*) AS n FROM ${T("services")} WHERE name = ?`,
            [probeName],
          ),
          0,
        );
      });
    },
  });
}
