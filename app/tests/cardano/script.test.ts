import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { deriveScript, lotTrackerCode, normalizeRegistry, type Blueprint, type Registry } from "../../src/lib/cardano/script";

const bp: Blueprint = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../contracts/cardano/plutus.json"), "utf8"));
const code = lotTrackerCode(bp);

// Same five keys as the Aiken tests in lot_tracker.ak.
const REG: Registry = {
  estate: ["e5".repeat(28)], factory: ["fa".repeat(28)], broker: ["b0".repeat(28)],
  auctioneer: ["a0".repeat(28)], exporter: ["e0".repeat(28)],
};

// Cross-checked against `aiken blueprint apply` / `hash` / `address` (aiken v1.1.24): identical.
const EXPECTED_POLICY = "d7bf1649418cff7263c6b61d48a3f212feffadd5c51713f6cca056c7";
const EXPECTED_ADDRESS = "addr_test1wrtm79jfgxx07unrc6mp6j9r7gf0alad6hz3wylkejs9d3cjqhl3c";

test("derived policy id and address match Aiken's own tooling", () => {
  const d = deriveScript(code, REG);
  assert.equal(d.policyId, EXPECTED_POLICY);
  assert.equal(d.scriptAddress, EXPECTED_ADDRESS);
});
test("derivation is deterministic", () => {
  assert.deepEqual(deriveScript(code, REG), deriveScript(code, REG));
});
test("changing any role key changes the script identity", () => {
  const other = { ...REG, exporter: ["e1".repeat(28)] };
  assert.notEqual(deriveScript(code, other).policyId, EXPECTED_POLICY);
});
test("uppercase key hashes are normalised to the same script", () => {
  const up = { ...REG, estate: ["E5".repeat(28)] };
  assert.equal(deriveScript(code, up).policyId, EXPECTED_POLICY);
});
test("rejects a key hash reused across roles", () => {
  assert.throws(() => normalizeRegistry({ ...REG, broker: REG.factory }), /each role needs its own wallet/);
});
test("rejects malformed key hashes and empty roles", () => {
  assert.throws(() => normalizeRegistry({ ...REG, estate: ["abc"] }), /56-hex/);
  assert.throws(() => normalizeRegistry({ ...REG, estate: [] }), /at least one/);
});
test("blueprint check rejects a split mint/spend script", () => {
  const bad: Blueprint = JSON.parse(JSON.stringify(bp));
  bad.validators.find((v) => v.title.endsWith(".mint"))!.compiledCode += "00";
  assert.throws(() => lotTrackerCode(bad), /different scripts/);
});
