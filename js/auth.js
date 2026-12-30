// The login gate. It only hides pages: anyone using this browser can still read
// the data in developer tools.
import { addUser, getUser, getUserByUsername } from "./db.js";
import { normalizeUsername } from "./logic.js";

/** localStorage key holding the logged-in user's id, and nothing else. */
export const USER_KEY = "study-partner:user-id";

const ITERATIONS = 600_000;
const SALT_BYTES = 16;

/** A refusal to show the visitor. `field` names the input it is about, if only one. */
export class AuthError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = "AuthError";
    this.field = field;
  }
}

const toText = (bytes) => btoa(String.fromCharCode(...bytes));
const toBytes = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** PBKDF2-SHA-256 of the password, as base64 text. `salt` is base64 text too. */
export async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: toBytes(salt), iterations: ITERATIONS },
    key,
    256,
  );
  return toText(new Uint8Array(bits));
}

/** Creates the account and logs it in. */
export async function register(username, password) {
  const salt = toText(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
  const passwordHash = await hashPassword(password, salt);
  let user;
  try {
    user = await addUser({ username: normalizeUsername(username), passwordHash, salt });
  } catch (error) {
    if (error?.name === "ConstraintError") throw new AuthError("That username is taken.", "username");
    throw error;
  }
  localStorage.setItem(USER_KEY, user.id);
}

export async function login(username, password) {
  const user = await getUserByUsername(normalizeUsername(username));
  // One message for both cases, so it does not tell which usernames exist.
  if (!user || (await hashPassword(password, user.salt)) !== user.passwordHash) {
    throw new AuthError("Wrong username or password.");
  }
  localStorage.setItem(USER_KEY, user.id);
}

export async function getCurrentUser() {
  const id = localStorage.getItem(USER_KEY);
  return id ? getUser(id) : null;
}

export function logout() {
  localStorage.removeItem(USER_KEY);
}
