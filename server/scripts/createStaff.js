// Creates a PetCare staff account.
// Run from the server folder: node scripts/createStaff.js
//
// Safety:
// - Checks for duplicate email addresses.
// - Password is entered twice using a hidden prompt.
// - Only the bcrypt hash is saved.
// - Creates a staff account only; existing accounts are not modified.

import { config } from "../src/config/env.js";
import { pool } from "../src/data/database/pool.js";
import * as userRepository from "../src/data/repositories/userRepository.js";
import { hashPassword } from "../src/business/security/passwordHasher.js";
import { validatePassword } from "../src/business/validators/authValidator.js";
import { askVisible, askHidden } from "./terminalPrompt.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_ATTEMPTS = 3;

async function main() {
  if (!process.stdin.isTTY) {
    console.error("Run this script in a normal terminal window.");
    return 1;
  }

  console.log("Create a PetCare staff account.");
  console.log("Press Ctrl+C to cancel.\n");

  let email = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !email; attempt++) {
    const typed = (await askVisible("Staff email: ")).trim().toLowerCase();

    if (!EMAIL_PATTERN.test(typed) || typed.length > 255) {
      console.error("Enter a valid email address.");
    } else if (await userRepository.emailExists(typed)) {
      console.error("That email already exists. Choose another.");
    } else {
      email = typed;
    }
  }

  if (!email) {
    console.error("Too many attempts. No staff account was created.");
    return 1;
  }

  let fullName = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !fullName; attempt++) {
    const typed = (await askVisible("Full name: ")).trim();

    if (!typed || typed.length > 100) {
      console.error("Enter a name of 1 to 100 characters.");
    } else {
      fullName = typed;
    }
  }

  if (!fullName) {
    console.error("Too many attempts. No staff account was created.");
    return 1;
  }

  console.log(
    "\nPassword needs at least 8 characters, including a letter and a number.",
  );

  let password = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !password; attempt++) {
    const first = await askHidden("Password (hidden): ");
    const problem = validatePassword(first, "Password");

    if (problem) {
      console.error(`  ${problem}`);
      continue;
    }

    const second = await askHidden("Type the password again: ");

    if (first !== second) {
      console.error("  Passwords do not match.");
      continue;
    }

    password = first;
  }

  if (!password) {
    console.error("Too many attempts. No staff account was created.");
    return 1;
  }

  const passwordHash = await hashPassword(password, config.auth.bcryptRounds);

  password = "";

  const id = await userRepository.createStaff({
    email,
    passwordHash,
    fullName,
  });

  console.log(`\nStaff account created: ${email} (user id ${id}).`);
  console.log("You can now log in using the Staff role.");
  return 0;
}

let exitCode = 1;

try {
  exitCode = await main();
} catch (error) {
  if (error.code === "ER_DUP_ENTRY") {
    console.error("That email already exists. No account was created.");
  } else {
    console.error(
      `Could not create staff account (${error.code || error.message}).`,
    );
  }
} finally {
  await pool.end();
}

process.exit(exitCode);
