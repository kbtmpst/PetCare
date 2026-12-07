// Tests for the transaction validator (no database, no Express).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAYMENT_METHODS,
  TRANSACTION_STATUSES,
  parseId,
  validatePaymentInput,
} from "../src/business/validators/transactionValidator.js";

// ---- the lists -------------------------------------------------------------------------------------------------

test("the allowed lists match the ENUM columns of the transactions table", () => {
  assert.deepEqual(TRANSACTION_STATUSES, ["Pending", "Paid", "Refunded"]);
  assert.deepEqual(PAYMENT_METHODS, ["Cash", "GCash", "Card"]);
});

// ---- parseId ---------------------------------------------------------------------------------------------------

test("parseId accepts a plain positive whole number, as a number or as text", () => {
  assert.equal(parseId(7), 7);
  assert.equal(parseId("7"), 7);
  assert.equal(parseId("4294967295"), 4294967295); // the largest INT UNSIGNED
  assert.equal(parseId("10"), 10);
});

test("parseId rejects everything else", () => {
  for (const value of [
    "abc",
    "0",
    "-1",
    "1.5",
    "1e3",
    " 7",
    "7 ",
    "07",
    "+7",
    "",
    null,
    undefined,
    "4294967296",
    0,
    -3,
    1.5,
    NaN,
    Infinity,
    {},
    [],
    [7],
    true,
    "7; DROP TABLE transactions",
  ]) {
    assert.equal(parseId(value), null, `${JSON.stringify(value)}`);
  }
});

// ---- validatePaymentInput --------------------------------------------------------------------------------------

test("each allowed payment method is accepted exactly", () => {
  for (const method of PAYMENT_METHODS) {
    assert.deepEqual(validatePaymentInput({ paymentMethod: method }), {
      errors: {},
      paymentMethod: method,
    });
  }
});

test("a missing, empty or null payment method is 'required'", () => {
  for (const body of [
    {},
    { paymentMethod: "" },
    { paymentMethod: null },
    { paymentMethod: undefined },
  ]) {
    const { errors, paymentMethod } = validatePaymentInput(body);
    assert.deepEqual(errors, { paymentMethod: "Payment method is required." });
    assert.equal(paymentMethod, undefined);
  }
});

test("anything that is not exactly one of the three methods is refused", () => {
  const message = "Payment method must be one of: Cash, GCash, Card.";
  for (const value of [
    "Cheque",
    "cash",
    "CASH",
    "gcash",
    "Gcash",
    " Cash",
    "Cash ",
    "Cash,GCash",
    "Paypal",
    0,
    1,
    true,
    false,
    {},
    [],
    ["Cash"],
    { toString: () => "Cash" },
  ]) {
    const { errors, paymentMethod } = validatePaymentInput({
      paymentMethod: value,
    });
    assert.deepEqual(errors, { paymentMethod: message }, JSON.stringify(value));
    assert.equal(paymentMethod, undefined);
  }
});

test("a body that is not an object is treated as having no payment method", () => {
  for (const body of [undefined, null, "Cash", 5, true, [], ["Cash"]]) {
    assert.deepEqual(
      validatePaymentInput(body).errors,
      { paymentMethod: "Payment method is required." },
      JSON.stringify(body),
    );
  }
});

test("everything except the payment method is ignored (amount, status, dates, id)", () => {
  const result = validatePaymentInput({
    paymentMethod: "Card",
    amount: 1,
    status: "Refunded",
    paidDate: "2000-01-01",
    date: "2000-01-01",
    id: 9,
    appointmentId: 3,
  });
  assert.deepEqual(result, { errors: {}, paymentMethod: "Card" });
  assert.deepEqual(Object.keys(result).sort(), ["errors", "paymentMethod"]);
});

test("the validator does not change the body it is given", () => {
  const body = { paymentMethod: "Cash", extra: 1 };
  validatePaymentInput(body);
  assert.deepEqual(body, { paymentMethod: "Cash", extra: 1 });
});
