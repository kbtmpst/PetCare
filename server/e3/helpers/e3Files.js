// E3 FILE LISTER (Batch C1): finds the names of the E3 integration test files for `node e3/run.js --list`.
//
// STRICTLY OFFLINE and read-only: it lists the NAMES in the e3 folder and nothing else. It does not open or read any file,
// does not import any test file (importing one would run its code), connects to nothing and never touches process.env.
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// An integration test file is e3/<name>.e3.js (the same rule the discovery self-test enforces).
export const TEST_FILE_PATTERN = /^[A-Za-z0-9]+\.e3\.js$/;

export function defaultTestDirectory() {
  return fileURLToPath(new URL("../", import.meta.url)); // the e3 folder
}

// "readDirectory" lets the self-tests hand in a fake list of names.
export function findTestFiles(
  directory = defaultTestDirectory(),
  { readDirectory = readdirSync } = {},
) {
  return readDirectory(directory)
    .filter((name) => typeof name === "string" && TEST_FILE_PATTERN.test(name))
    .sort();
}
