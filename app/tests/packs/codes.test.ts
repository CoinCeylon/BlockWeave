import assert from "node:assert/strict";
import test from "node:test";
import { CODE_BITS, formatPackCode, generatePackCode, hashDeviceToken, hashPackCode, isDeviceToken, newDeviceToken, normalizePackCode } from "../../src/lib/packs/codes";

test("a pack code carries at least 128 random bits", () => {
  assert.ok(CODE_BITS >= 128);
  const c = generatePackCode();
  assert.match(c, /^[A-Z2-7]{30}$/);
});

test("codes are unique across a large sample (no obvious bias or reuse)", () => {
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (let i = 0; i < 5000; i++) {
    const c = generatePackCode();
    assert.ok(!seen.has(c));
    seen.add(c);
    for (const ch of c) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  assert.equal(counts.size, 32, "every symbol of the alphabet appears");
  const expected = (5000 * 30) / 32;
  for (const n of counts.values()) assert.ok(Math.abs(n - expected) < expected * 0.1, "symbols are roughly evenly used");
});

test("code generation uses every byte it is given (all 150 bits come from the random source)", () => {
  const zeros = generatePackCode(() => Buffer.alloc(19, 0));
  const ones = generatePackCode(() => Buffer.alloc(19, 255));
  assert.equal(zeros, "A".repeat(30));
  assert.equal(ones, "7".repeat(30));
});

test("normalisation accepts printed forms and rejects everything else without throwing", () => {
  const c = generatePackCode();
  assert.equal(normalizePackCode(formatPackCode(c).toLowerCase()), c);
  assert.equal(normalizePackCode(` ${c} `), c);
  for (const bad of ["", "abc", c + "A", c.slice(1), "1".repeat(30), "!".repeat(30), null, undefined, 42, {}, [], "A".repeat(10_000)]) assert.equal(normalizePackCode(bad), null);
});

test("hashes are 64 hex, deterministic, and a code hash never equals a device hash", () => {
  const c = generatePackCode();
  assert.match(hashPackCode(c), /^[0-9a-f]{64}$/);
  assert.equal(hashPackCode(c), hashPackCode(c));
  assert.notEqual(hashPackCode(c), hashPackCode(generatePackCode()));
  assert.notEqual(hashPackCode(c), hashDeviceToken(c));
});

test("device tokens are 256 random bits, validated, and never stored as-is", () => {
  const t = newDeviceToken();
  assert.ok(isDeviceToken(t));
  assert.equal(Buffer.from(t, "base64url").length, 32);
  assert.notEqual(newDeviceToken(), t);
  assert.ok(!hashDeviceToken(t).includes(t));
  for (const bad of ["", "short", t + "x", t.slice(1), "!".repeat(43), null, 5]) assert.equal(isDeviceToken(bad), false);
});
