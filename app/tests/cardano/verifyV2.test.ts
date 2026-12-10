// checkLotV2 turns a read-model lot into PASS/FAIL lines. It must fail loudly on anything not fully verified.
import test from "node:test";
import assert from "node:assert/strict";
import { checkLotV2 } from "../../scripts/cardano/verifyV2";
import type { ChainLotV2, HistoryRowV2 } from "../../src/lib/cardano/v2/lotView";

const H = (n: number) => String(n).padStart(2, "0").repeat(32);
const row = (stage: HistoryRowV2["stage"], n: number, status: HistoryRowV2["payload"]["status"] = "verified"): HistoryRowV2 =>
  ({ stage, by: "k", byName: "factory", at: 1, txHash: H(n), outputIndex: 0, digest: H(50 + n), payload: { status, problems: status === "verified" ? [] : ["x"] }, envelope: null });
const lot = (over: Partial<ChainLotV2> = {}, history = [row("Harvested", 1), row("Processed", 2)]): ChainLotV2 => ({
  schemaVersion: 2, lotName: "ab".repeat(32), lotId: "LOT-1", stage: "Processed", estate: "e", estateName: "estate", holder: "f", holderName: "factory",
  origin: {}, processing: {}, brokerage: null, sale: null, export: null, history,
  chain: { assetUnit: "u", policyId: "p", scriptAddress: "a", utxo: { txHash: H(2), outputIndex: 0 }, historyOk: true, problems: [], payloadsOk: true, checkpointCount: history.length },
  ...over,
});

test("a fully verified lot passes, including the expected stage, digest and transaction", () => {
  const r = checkLotV2(lot(), { stage: "Processed", digest: H(52), txHash: H(2), checkpoints: 2 });
  assert.equal(r.ok, true, r.lines.join("\n"));
  assert.ok(r.lines.every((l) => l.startsWith("PASS")));
});

test("each way a lot can be wrong produces a FAIL line", () => {
  const bad: [string, ReturnType<typeof checkLotV2>][] = [
    ["missing lot", checkLotV2(null)],
    ["history not ok", checkLotV2(lot({ chain: { ...lot().chain, historyOk: false, problems: ["gap"] } }))],
    ["payloads not ok", checkLotV2(lot({ chain: { ...lot().chain, payloadsOk: false } }))],
    ["payload unavailable", checkLotV2(lot({}, [row("Harvested", 1), row("Processed", 2, "unavailable")]))],
    ["payload mismatch", checkLotV2(lot({}, [row("Harvested", 1, "mismatch"), row("Processed", 2)]))],
    ["wrong stage", checkLotV2(lot(), { stage: "Brokered" })],
    ["wrong digest", checkLotV2(lot(), { digest: H(99) })],
    ["wrong tx", checkLotV2(lot(), { txHash: H(99) })],
    ["wrong count", checkLotV2(lot(), { checkpoints: 3 })],
    ["history length does not match the stage", checkLotV2(lot({}, [row("Harvested", 1)]))],
  ];
  for (const [what, r] of bad) {
    assert.equal(r.ok, false, what);
    assert.ok(r.lines.some((l) => l.startsWith("FAIL")), what);
  }
});
