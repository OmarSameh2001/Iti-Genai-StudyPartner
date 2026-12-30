// Pure functions only: no DOM, storage or network, so Node can test them.
// The *Error functions return a message to show, or null when the value is fine.

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const PASSWORD_MIN = 8;
export const SUBJECT_NAME_MAX = 80;
const FILE_TYPES = ["pdf", "txt", "md"];

/** Turns a location hash into { name, params, open }. `open` pages need no login. */
export function parseRoute(hash) {
  const parts = hash.replace(/^#?\/?/, "").replace(/\/$/, "").split("/");
  const [first, id, tab = "material"] = parts;
  if (parts.length === 1) {
    if (first === "") return { name: "subjects", params: {}, open: false };
    if (first === "login" || first === "register") return { name: first, params: {}, open: true };
  }
  if (first === "subjects" && id && parts.length <= 3 && tab === "material") {
    return { name: "subject", params: { id, tab }, open: false };
  }
  return { name: "not-found", params: {}, open: false };
}

/** Usernames ignore case and surrounding spaces, so "Omar " and "omar" are one account. */
export function normalizeUsername(username) {
  return username.normalize("NFC").trim().toLowerCase();
}

export function usernameError(username) {
  const name = normalizeUsername(username);
  if (!name) return "Enter a username.";
  if (!/^[\p{L}\p{M}\p{N}._-]{3,30}$/u.test(name)) {
    return "Use 3 to 30 letters, numbers, dots, dashes or underscores.";
  }
  return null;
}

export function passwordError(password) {
  if (!password) return "Enter a password.";
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  return null;
}

export function subjectNameError(name) {
  const length = name.trim().length;
  if (length === 0) return "Enter a name.";
  if (length > SUBJECT_NAME_MAX) return `Use at most ${SUBJECT_NAME_MAX} characters.`;
  return null;
}

/** File type from the extension: browsers often report no MIME type for .md files. */
export function fileType(filename) {
  const match = /.\.([^.]+)$/.exec(filename);
  const extension = match?.[1].toLowerCase();
  return FILE_TYPES.includes(extension) ? extension : null;
}

/**
 * Checks an upload. `head` is the first bytes of the file (1 KB is enough),
 * used to refuse other files renamed to .pdf.
 */
export function fileError({ name, size, head }) {
  const type = fileType(name);
  if (!type) return "Only PDF, TXT and MD files can be uploaded.";
  if (size === 0) return "This file is empty.";
  if (size > MAX_FILE_BYTES) return "This file is larger than 20 MB.";
  if (type === "pdf" && !new TextDecoder("latin1").decode(head).includes("%PDF-")) {
    return "This file is not a valid PDF.";
  }
  return null;
}
