import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fileError,
  fileType,
  MAX_FILE_BYTES,
  normalizeUsername,
  parseRoute,
  passwordError,
  subjectNameError,
  usernameError,
} from "../../js/logic.js";

const bytes = (text) => new TextEncoder().encode(text);

test("parseRoute: only login and register are open", () => {
  assert.deepEqual(parseRoute("#/login"), { name: "login", params: {}, open: true });
  assert.deepEqual(parseRoute("#/register"), { name: "register", params: {}, open: true });
  for (const hash of ["", "#", "#/", "#/subjects/1", "#/nonsense", "#/login/extra"]) {
    assert.equal(parseRoute(hash).open, false, hash);
  }
});

test("parseRoute: subjects list and subject page", () => {
  for (const hash of ["", "#", "#/"]) assert.equal(parseRoute(hash).name, "subjects");
  const page = { name: "subject", params: { id: "a-1", tab: "material" }, open: false };
  assert.deepEqual(parseRoute("#/subjects/a-1"), page);
  assert.deepEqual(parseRoute("#/subjects/a-1/"), page);
  assert.deepEqual(parseRoute("#/subjects/a-1/material"), page);
});

test("parseRoute: anything else is not found", () => {
  for (const hash of ["#/subjects", "#/subjects//material", "#/subjects/a/quiz", "#/subjects/a/material/x", "#/x"]) {
    assert.equal(parseRoute(hash).name, "not-found", hash);
  }
});

test("usernames ignore case and surrounding spaces", () => {
  assert.equal(normalizeUsername("  Omar "), "omar");
});

test("usernameError", () => {
  for (const ok of ["omar", "a.b", "user_1", "x-y", "عمر", "a".repeat(30)]) assert.equal(usernameError(ok), null, ok);
  assert.match(usernameError("   "), /Enter a username/);
  for (const bad of ["ab", "a".repeat(31), "two words", "a@b.c"]) assert.match(usernameError(bad), /3 to 30/, bad);
});

test("passwordError", () => {
  assert.match(passwordError(""), /Enter a password/);
  assert.match(passwordError("1234567"), /at least 8/);
  assert.equal(passwordError("12345678"), null);
});

test("subjectNameError", () => {
  assert.match(subjectNameError("  "), /Enter a name/);
  assert.match(subjectNameError("a".repeat(81)), /at most 80/);
  assert.equal(subjectNameError(` ${"a".repeat(80)} `), null);
});

test("fileType reads the last extension, in any case", () => {
  assert.equal(fileType("notes.md"), "md");
  assert.equal(fileType("Week.1.PDF"), "pdf");
  assert.equal(fileType("Lecture 1..pdf"), "pdf");
  for (const bad of ["run.exe", "notes.pdf.exe", "pdf", ".md", "notes."]) assert.equal(fileType(bad), null, bad);
});

test("fileError: type and size limits", () => {
  const head = bytes("hello");
  assert.equal(fileError({ name: "a.txt", size: MAX_FILE_BYTES, head }), null);
  assert.match(fileError({ name: "a.txt", size: MAX_FILE_BYTES + 1, head }), /20 MB/);
  assert.match(fileError({ name: "a.txt", size: 0, head: bytes("") }), /empty/);
  assert.match(fileError({ name: "a.png", size: 5, head }), /Only PDF, TXT and MD/);
});

test("fileError: a .pdf must look like a PDF", () => {
  assert.equal(fileError({ name: "a.pdf", size: 9, head: bytes("%PDF-1.7\n") }), null);
  assert.match(fileError({ name: "a.pdf", size: 5, head: bytes("hello") }), /not a valid PDF/);
});
