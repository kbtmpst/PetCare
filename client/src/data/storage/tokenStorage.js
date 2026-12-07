// DATA LAYER: remembers the login token in the browser, so a page refresh keeps you logged in.
// The token is stored in localStorage (the browser's small private storage for this website).
// Only this file touches it. If the browser blocks storage (for example in a private window), every function
// still works: the login just lasts until the page is refreshed.
const TOKEN_KEY = "petcare_token";

let memoryToken = null; // used when localStorage is not available

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

export function saveToken(token) {
  memoryToken = token;
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // storage is blocked: the in-memory copy is enough for this page visit
  }
}

export function clearToken() {
  memoryToken = null;
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // nothing to clean up
  }
}
