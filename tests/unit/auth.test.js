import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import { hashPassword } from "../../js/auth.js";

const salt = Buffer.alloc(16, 1).toString("base64");
const otherSalt = Buffer.alloc(16, 2).toString("base64");
const password = "correct horse battery";

test("the same password and salt give the same hash", async () => {
  assert.equal(await hashPassword(password, salt), await hashPassword(password, salt));
});

test("a different salt gives a different hash", async () => {
  assert.notEqual(await hashPassword(password, salt), await hashPassword(password, otherSalt));
});

test("a different password gives a different hash", async () => {
  assert.notEqual(await hashPassword(password, salt), await hashPassword(`${password}!`, salt));
});

test("the hash is 32 bytes of text without the password in it", async () => {
  const hash = await hashPassword(password, salt);
  const bytes = Buffer.from(hash, "base64");
  assert.equal(bytes.length, 32);
  assert.ok(!hash.includes(password));
  assert.ok(!bytes.includes(password));
});

test("the hash is PBKDF2-SHA-256 with 600000 iterations", async () => {
  const expected = pbkdf2Sync(password, Buffer.from(salt, "base64"), 600_000, 32, "sha256");
  assert.equal(await hashPassword(password, salt), expected.toString("base64"));
});
