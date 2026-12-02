import test from "node:test";
import assert from "node:assert/strict";
import { lotNameFromSeed } from "../../src/lib/cardano/lotName";

// Same seed and expected name as the Aiken test `lot_name_matches_offchain_fixture`.
const SEED = { txHash: "5eed".repeat(16), outputIndex: 0 };
const EXPECTED = "2a43923f8b3f6029267ab794cbecbc510b6f862c80ce3bbb7f81085fbca0ad7f";

test("lot name matches the value pinned in lot_tracker.ak", () => {
  assert.equal(lotNameFromSeed(SEED), EXPECTED);
});
test("lot name is 32 bytes and depends on the output index", () => {
  assert.equal(lotNameFromSeed(SEED).length, 64);
  assert.notEqual(lotNameFromSeed({ ...SEED, outputIndex: 1 }), EXPECTED);
});
test("uppercase tx hash gives the same name", () => {
  assert.equal(lotNameFromSeed({ ...SEED, txHash: SEED.txHash.toUpperCase() }), EXPECTED);
});
test("rejects malformed seeds", () => {
  assert.throws(() => lotNameFromSeed({ txHash: "abcd", outputIndex: 0 }));
  assert.throws(() => lotNameFromSeed({ ...SEED, outputIndex: -1 }));
  assert.throws(() => lotNameFromSeed({ ...SEED, outputIndex: 1.5 }));
});
