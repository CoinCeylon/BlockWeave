import test from "node:test";
import assert from "node:assert/strict";
import type { UTxO } from "@meshsdk/core";
import { runMint, type Journal, type MintDeps, type MintOptions } from "../../scripts/cardano/mintRunner";
import { BlockfrostError } from "../../scripts/cardano/blockfrost";
import type { BuiltMint } from "../../src/lib/cardano/mintTx";
import type { LotDatumFields } from "../../src/lib/cardano/codecs";
import type { VerifyReport } from "../../scripts/cardano/mintVerify";

const POLICY = "78f6ddcdf896e477da710cdb76f8ef6600c8b2b86a47d694bda39c73";
const SCRIPT = "addr_test1wpu0dhwdlztwga76wyxdkahcaanqpj9jhp4y0455hk3ecuck8pzra";
const ESTATE = "4021d3c8891f2746df715f8aa712a170b9d9794cdec955ef42f7e337";
const ADDR = "addr_test1qestate";
const u = (ada: number, hash: string, i = 0): UTxO => ({ input: { txHash: hash.repeat(32).slice(0, 64), outputIndex: i }, output: { address: ADDR, amount: [{ unit: "lovelace", quantity: String(ada * 1_000_000) }] } });
const LOT = { region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: Date.UTC(2026, 10, 20), note: "" };

const TTL = 1000;
type World = {
  utxos: UTxO[]; confirmed: Set<string>; slot: number; nonce: number;
  built: number; signed: number; submitted: string[]; verified: number;
  journal: Journal; logs: string[];
  submitMode: "ok" | "reject400" | "network" | "ok-but-never-confirms";
  signFails: boolean; buildFails: boolean; answer: boolean; verifyOk: boolean;
  journalAtSubmit: Journal | null;
};

function world(over: Partial<World> = {}) {
  const w: World = {
    utxos: [u(9934, "aa"), u(5, "bb")], confirmed: new Set(), slot: 10, nonce: 0, built: 0, signed: 0, submitted: [], verified: 0,
    journal: { entries: [] }, logs: [], submitMode: "ok", signFails: false, buildFails: false, answer: true, verifyOk: true, journalAtSubmit: null, ...over,
  };
  const hashOf = (n: number) => (`${n}`.padStart(2, "0") + "f0").repeat(16).slice(0, 64);
  const deps: MintDeps = {
    estateAddress: ADDR, policyId: POLICY, scriptAddress: SCRIPT,
    utxos: async () => w.utxos,
    tip: async () => ({ slot: w.slot, height: 1 }),
    txDetail: async (h) => (w.confirmed.has(h) ? { block: "blk", blockHeight: 1, validContract: true } : null),
    build: async ({ seed }) => {
      if (w.buildFails) throw new Error("validator said no");
      w.built++;
      const n = ++w.nonce;
      const datum: LotDatumFields = { lotName: hashOf(n), estate: ESTATE, ...LOT, stage: "Harvested", holder: ESTATE, sale: null };
      const b: BuiltMint = {
        unsignedTx: `unsigned-${n}`, txHash: hashOf(100 + n), lotName: datum.lotName, assetUnit: POLICY + datum.lotName, datum, datumCbor: "d87980",
        lockedLovelace: 3_500_000n, fee: 250_000n, ttlSlot: TTL, seed: { ...seed.input }, collateral: { txHash: "bb".repeat(32), outputIndex: 0 },
      };
      return b;
    },
    sign: async (unsigned, expected) => { if (w.signFails) throw new Error("wrong key"); w.signed++; return `signed(${unsigned}|${expected})`; },
    submit: async (tx) => {
      w.journalAtSubmit = structuredClone(w.journal);
      if (w.submitMode === "reject400") throw new BlockfrostError("BadInputsUTxO", 400);
      if (w.submitMode === "network") throw new Error("socket hang up");
      w.submitted.push(tx);
      const hash = /\|(.*)\)$/.exec(tx)?.[1] ?? "";
      if (w.submitMode === "ok") w.confirmed.add(hash);
      return hash;
    },
    verify: async (e) => { w.verified++; return { ok: w.verifyOk, unit: e.lotName, txHash: e.txHash, datum: e.datum, checks: [{ name: "stub", ok: w.verifyOk, detail: "stub" }] } as VerifyReport; },
    journal: { read: () => structuredClone(w.journal), write: (j) => { w.journal = structuredClone(j); } },
    confirm: async () => w.answer,
    log: (l) => w.logs.push(l),
    sleep: async (ms) => { w.slot += Math.ceil(ms / 1000); },
    now: () => "2026-11-26T00:00:00.000Z",
  };
  return { w, deps };
}
const OPT = (o: Partial<MintOptions> = {}): MintOptions => ({ lot: LOT, dryRun: false, recover: false, resubmit: false, timeoutMs: 30_000, pollMs: 10_000, ...o });
const text = (w: World) => w.logs.join("\n");
const status = (w: World) => w.journal.entries.map((e) => e.status);

test("dry run builds and prints the plan, signs and journals nothing", async () => {
  const { w, deps } = world();
  assert.equal(await runMint(deps, OPT({ dryRun: true })), 0);
  assert.equal(w.built, 1); assert.equal(w.signed, 0); assert.equal(w.submitted.length, 0);
  assert.deepEqual(w.journal.entries, []);
  assert.match(text(w), /MINT PLAN/);
  assert.match(text(w), /real validator accepted/);
});

test("happy path: signs, journals before submitting, confirms, verifies, exit 0", async () => {
  const { w, deps } = world();
  assert.equal(await runMint(deps, OPT()), 0);
  assert.equal(w.submitted.length, 1);
  assert.deepEqual(status(w), ["confirmed"]);
  assert.equal(w.verified, 1);
  assert.match(text(w), /Lot passport minted/);
  // the signed tx was already in the journal at the moment of submission
  assert.equal(w.journalAtSubmit!.entries.length, 1);
  assert.equal(w.journalAtSubmit!.entries[0].status, "prepared");
  assert.equal(w.journalAtSubmit!.entries[0].signedTx, w.submitted[0]);
});

test("refuses (exit 1) when the estate wallet has one big UTxO: points at cardano:prepare, builds nothing", async () => {
  const { w, deps } = world({ utxos: [u(9939, "aa")] });
  assert.equal(await runMint(deps, OPT()), 1);
  assert.equal(w.built, 0);
  assert.match(text(w), /cardano:prepare/);
});

test("declined confirmation: nothing signed, nothing journaled", async () => {
  const { w, deps } = world({ answer: false });
  assert.equal(await runMint(deps, OPT()), 1);
  assert.equal(w.signed, 0); assert.deepEqual(w.journal.entries, []);
});

test("build failure and signing failure exit 1 without journal entries", async () => {
  const a = world({ buildFails: true });
  assert.equal(await runMint(a.deps, OPT()), 1);
  assert.equal(a.w.signed, 0);
  const b = world({ signFails: true });
  assert.equal(await runMint(b.deps, OPT()), 1);
  assert.deepEqual(b.w.journal.entries, []);
});

test("a node rejection (4xx) abandons the entry and exits 1", async () => {
  const { w, deps } = world({ submitMode: "reject400" });
  assert.equal(await runMint(deps, OPT()), 1);
  assert.deepEqual(status(w), ["abandoned"]);
  assert.match(w.journal.entries[0].note ?? "", /BadInputsUTxO/);
});

test("unknown submit outcome keeps the signed tx, exits 2, and --recover finishes it without resubmitting", async () => {
  const { w, deps } = world({ submitMode: "network" });
  assert.equal(await runMint(deps, OPT()), 2);
  assert.deepEqual(status(w), ["prepared"]);
  assert.match(text(w), /--recover/);

  // the transaction had in fact reached the chain
  w.confirmed.add(w.journal.entries[0].txHash);
  w.logs.length = 0;
  assert.equal(await runMint(deps, OPT({ recover: true })), 0);
  assert.deepEqual(status(w), ["confirmed"]);
  assert.equal(w.submitted.length, 0, "recovery must not resubmit a transaction that is already confirmed");
  assert.match(text(w), /Lot passport minted/);
});

test("while an earlier mint is pending (not confirmed, TTL not passed) a new mint is refused", async () => {
  const { w, deps } = world({ submitMode: "ok-but-never-confirms" });
  assert.equal(await runMint(deps, OPT({ timeoutMs: 20_000 })), 2);
  assert.deepEqual(status(w), ["submitted"]);
  const built = w.built, signed = w.signed;
  w.logs.length = 0;
  assert.equal(await runMint(deps, OPT()), 1);
  assert.equal(w.built, built, "must not even build a second mint");
  assert.equal(w.signed, signed);
  assert.match(text(w), /still pending/);
  assert.deepEqual(status(w), ["submitted"]);
});

test("--recover --resubmit sends the stored bytes again, once", async () => {
  const { w, deps } = world({ submitMode: "ok-but-never-confirms" });
  await runMint(deps, OPT({ timeoutMs: 10_000 }));
  const stored = w.journal.entries[0].signedTx;
  w.submitMode = "ok"; // the node now accepts and includes it
  assert.equal(await runMint(deps, OPT({ recover: true, resubmit: true })), 0);
  assert.equal(w.submitted.length, 2);
  assert.equal(w.submitted[1], stored, "identical bytes");
  assert.deepEqual(status(w), ["confirmed"]);
});

test("--recover without --resubmit never submits, and reports what it is waiting for", async () => {
  const { w, deps } = world({ submitMode: "ok-but-never-confirms" });
  await runMint(deps, OPT({ timeoutMs: 10_000 }));
  const n = w.submitted.length;
  assert.equal(await runMint(deps, OPT({ recover: true, timeoutMs: 10_000 })), 2);
  assert.equal(w.submitted.length, n);
});

test("TTL passed without inclusion: entry is abandoned, and a fresh mint may start", async () => {
  const { w, deps } = world({ submitMode: "ok-but-never-confirms" });
  assert.equal(await runMint(deps, OPT({ timeoutMs: 10_000 })), 2);
  w.slot = TTL + 5; // chain moved past the TTL
  w.submitMode = "ok";
  assert.equal(await runMint(deps, OPT()), 0);
  assert.deepEqual(status(w), ["abandoned", "confirmed"]);
  assert.match(w.journal.entries[0].note ?? "", /TTL/);
  assert.equal(w.built, 2);
});

test("expiry noticed while waiting right after submitting: exit 1, safe to retry", async () => {
  const { w, deps } = world({ submitMode: "ok-but-never-confirms", slot: TTL - 5 });
  assert.equal(await runMint(deps, OPT({ timeoutMs: 60_000 })), 1);
  assert.deepEqual(status(w), ["abandoned"]);
  assert.match(text(w), /safe to run the mint again/);
});

test("an earlier mint that confirmed meanwhile is finished and verified; no new mint in the same run", async () => {
  const { w, deps } = world({ submitMode: "network" });
  await runMint(deps, OPT());
  w.confirmed.add(w.journal.entries[0].txHash);
  const built = w.built;
  assert.equal(await runMint(deps, OPT()), 0);
  assert.equal(w.built, built);
  assert.deepEqual(status(w), ["confirmed"]);
  assert.match(text(w), /Run the command again to mint another lot/);
});

test("confirmed but verification failing exits 2 and says which check failed", async () => {
  const { w, deps } = world({ verifyOk: false });
  assert.equal(await runMint(deps, OPT()), 2);
  assert.match(text(w), /FAIL/);
  assert.deepEqual(status(w), ["confirmed"]);
});

test("a second lot after a confirmed first one uses a different seed/name", async () => {
  const { w, deps } = world();
  await runMint(deps, OPT());
  w.utxos = [u(9900, "cc"), u(5, "dd")];
  assert.equal(await runMint(deps, OPT()), 0);
  assert.equal(w.journal.entries.length, 2);
  assert.notEqual(w.journal.entries[0].lotName, w.journal.entries[1].lotName);
});

test("recover with an empty journal is a harmless no-op", async () => {
  const { w, deps } = world();
  assert.equal(await runMint(deps, OPT({ recover: true })), 0);
  assert.equal(w.built, 0);
  assert.match(text(w), /Nothing left to recover/);
});
