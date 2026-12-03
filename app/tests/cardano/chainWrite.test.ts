// The browser-side write flow with every side effect faked: prepare -> wallet signs -> submit -> block -> lot visible.
import test from "node:test";
import assert from "node:assert/strict";
import { advanceWithWallet, mintWithWallet, type WriteDeps } from "../../src/lib/cardano/chainWrite";
import type { PreparedTx } from "../../src/lib/cardano/chainTx";
import type { LotWithHistory, Party } from "../../src/lib/types";
import type { PendingTx, TxProgressState } from "../../src/lib/txProgress";

const H = "ab".repeat(32);
const LOT = "cd".repeat(32);
const party: Party = { id: "k", name: "Estate", role: "estate" };
const prepared = (over: Partial<PreparedTx> = {}): PreparedTx => ({
  kind: "mint", txHash: H, unsignedTx: "84aa", token: "t".repeat(64), role: "estate", lotName: LOT, ttlSlot: 900, toStage: "Harvested",
  feeLovelace: "200000", lockedLovelace: "3000000", summary: ["Mint lot cdcdcdcdcdcd…", "Network fee 0.20 tADA"], ...over,
});
const lotAt = (stage: string) => ({ lotName: LOT, stage }) as unknown as LotWithHistory;

type Script = {
  prepare?: PreparedTx | Error;
  sign?: string | Error;
  submit?: Error;
  status?: Array<{ state: "pending" | "confirmed" | "expired"; validContract?: boolean } | Error>;
  lots?: Array<LotWithHistory | null | Error>;
};

function harness(s: Script, opts: Partial<WriteDeps> = {}) {
  const log: string[] = [];
  const progress: TxProgressState[] = [];
  const pending: Array<PendingTx | null> = [];
  const posts: Array<{ url: string; body: any }> = [];
  const statuses = [...(s.status ?? [{ state: "confirmed", validContract: true } as const])];
  const lots = [...(s.lots ?? [lotAt("Harvested")])];
  let slept = 0;
  const deps: WriteDeps = {
    addressHex: async () => "00aabb",
    sign: async (tx) => { log.push(`sign ${tx}`); if (s.sign instanceof Error) throw s.sign; return s.sign ?? "a10081"; },
    post: async <T,>(url: string, body: unknown) => {
      posts.push({ url, body });
      if (url.endsWith("/prepare")) { const p = s.prepare ?? prepared(); if (p instanceof Error) throw p; return p as T; }
      if (s.submit) throw s.submit;
      return { txHash: H } as T;
    },
    get: async <T,>(url: string) => { log.push(`get ${url}`); const v = statuses.length > 1 ? statuses.shift()! : statuses[0]; if (v instanceof Error) throw v; return v as T; },
    getLot: async () => { const v = lots.length > 1 ? lots.shift()! : lots[0]; if (v instanceof Error) throw v; return v; },
    progress: (p) => progress.push(p),
    savePending: (p) => pending.push(p),
    sleep: async () => { slept++; },
    pollMs: 1000, confirmTimeoutMs: 5000, visibleTimeoutMs: 5000,
    ...opts,
  };
  return { deps, log, progress, pending, posts, slept: () => slept };
}

test("mint: prepare, wallet signs the unsigned tx, server submits, block confirms, lot appears", async () => {
  const h = harness({});
  const lot = await mintWithWallet(h.deps, party, { region: "Uva", grade: "BOP", weightKg: 10, harvestDate: 1, note: "n" });
  assert.equal(lot.lotName, LOT);
  assert.deepEqual(h.posts.map((p) => p.url), ["/api/cardano/tx/prepare", "/api/cardano/tx/submit"]);
  assert.equal(h.posts[0].body.kind, "mint");
  assert.equal(h.posts[0].body.address, "00aabb"); // the wallet's current address, not anything the UI guessed
  assert.deepEqual(h.posts[1].body, { unsignedTx: "84aa", witnessSet: "a10081", token: "t".repeat(64) });
  assert.ok(h.log.includes("sign 84aa"));
  assert.deepEqual(h.progress.map((p) => p.phase), ["preparing", "signing", "submitting", "confirming", "confirming", "done"]);
  assert.deepEqual(h.progress[1].details, ["Mint lot cdcdcdcdcdcd…", "Network fee 0.20 tADA"]); // what the user approves is shown
  assert.equal(h.progress.at(-1)?.txHash, H);
  // a pending marker is saved before the block and cleared once it is confirmed
  assert.deepEqual(h.pending.map((p) => p?.txHash ?? null), [H, null]);
});

test("advance: waits until the lot shows the NEW stage (the chain reader can lag the block)", async () => {
  const h = harness({ prepare: prepared({ kind: "advance", toStage: "Processed" }), lots: [lotAt("Harvested"), lotAt("Harvested"), lotAt("Processed")] });
  const lot = await advanceWithWallet(h.deps, party, LOT, "CTC");
  assert.equal(lot.stage, "Processed");
  assert.deepEqual(h.posts[0].body, { kind: "advance", lotName: LOT, advance: { note: "CTC", sale: undefined, saleSource: undefined }, address: "00aabb" });
});

test("a declined signature stops everything: nothing is submitted, nothing is left pending", async () => {
  const h = harness({ sign: new Error("You declined to sign in the wallet. Nothing was sent.") });
  await assert.rejects(mintWithWallet(h.deps, party, {} as any), /declined to sign/);
  assert.deepEqual(h.posts.map((p) => p.url), ["/api/cardano/tx/prepare"]);
  assert.equal(h.pending.length, 0);
  assert.equal(h.progress.at(-1)?.phase, "failed");
  assert.match(h.progress.at(-1)!.text, /declined/);
});

test("a server refusal while preparing (wrong role, no collateral) is shown as is and nothing is signed", async () => {
  const h = harness({ prepare: new Error("Moving Harvested → Processed must be signed by the factory. This wallet is the broker.") });
  await assert.rejects(advanceWithWallet(h.deps, party, LOT, ""), /must be signed by the factory/);
  assert.equal(h.log.filter((l) => l.startsWith("sign")).length, 0);
  assert.equal(h.progress.at(-1)?.phase, "failed");
});

test("a node refusal at submit leaves no pending marker", async () => {
  const h = harness({ submit: new Error("Transaction rejected (HTTP 400): BadInputsUTxO") });
  await assert.rejects(mintWithWallet(h.deps, party, {} as any), /BadInputsUTxO/);
  assert.equal(h.pending.length, 0, "a refused transaction is not pending");
});

test("expiry is reported as 'nothing changed' and clears the pending marker", async () => {
  const h = harness({ status: [{ state: "pending" }, { state: "expired" }] });
  await assert.rejects(mintWithWallet(h.deps, party, {} as any), /expired.*Nothing changed/);
  assert.deepEqual(h.pending.map((p) => p?.txHash ?? null), [H, null]);
  assert.equal(h.progress.at(-1)?.txHash, H);
});

test("a slow block: tells the user the tx id, keeps the pending marker, and says not to repeat the step", async () => {
  const h = harness({ status: [{ state: "pending" }] });
  await assert.rejects(mintWithWallet(h.deps, party, {} as any), /not confirmed yet[\s\S]*Do not repeat/);
  assert.deepEqual(h.pending.map((p) => p?.txHash ?? null), [H], "pending stays so a reload can resume");
  assert.ok(h.slept() >= 4, "it polled for the whole window");
});

test("status polling survives a network blip", async () => {
  const h = harness({ status: [new Error("blip"), { state: "pending" }, { state: "confirmed", validContract: true }] });
  const lot = await mintWithWallet(h.deps, party, {} as any);
  assert.equal(lot.lotName, LOT);
});

test("a transaction the script refused after inclusion is reported, not shown as success", async () => {
  const h = harness({ status: [{ state: "confirmed", validContract: false }] });
  await assert.rejects(mintWithWallet(h.deps, party, {} as any), /script refused it/);
  assert.equal(h.progress.at(-1)?.phase, "failed");
});

test("confirmed but the reader never shows the lot: says so instead of claiming success", async () => {
  const h = harness({ lots: [null] });
  await assert.rejects(mintWithWallet(h.deps, party, {} as any), /has not caught up/);
});

import { resumePending } from "../../src/lib/cardano/chainWrite";

test("resume after a reload: confirmed clears the marker; expired clears it too; still pending keeps it", async () => {
  const p: PendingTx = { txHash: H, ttlSlot: 900, kind: "mint", lotName: LOT };
  let h = harness({ status: [{ state: "pending" }, { state: "confirmed", validContract: true }] });
  assert.equal(await resumePending(h.deps, p), "confirmed");
  assert.deepEqual(h.pending, [null]);
  assert.equal(h.progress.at(-1)?.phase, "done");

  h = harness({ status: [{ state: "expired" }] });
  assert.equal(await resumePending(h.deps, p), "expired");
  assert.deepEqual(h.pending, [null]);
  assert.match(h.progress.at(-1)!.text, /Nothing changed/);

  h = harness({ status: [{ state: "pending" }] });
  assert.equal(await resumePending(h.deps, p), "pending");
  assert.deepEqual(h.pending, []);
  assert.match(h.progress.at(-1)!.text, /do not repeat/);

  h = harness({ status: [{ state: "confirmed", validContract: false }] });
  await resumePending(h.deps, p);
  assert.equal(h.progress.at(-1)?.phase, "failed");
});
