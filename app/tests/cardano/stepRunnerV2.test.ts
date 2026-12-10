// The v2 step runner with every side effect faked: the order of operations (record stored, then signed, then
// journaled, then submitted), every failure path, crash recovery, and "never a second step while one is open".
import test from "node:test";
import assert from "node:assert/strict";
import { runStep, type StepDeps, type StepEntry, type StepJournal, type StepOptions, type StepPlan } from "../../scripts/cardano/stepRunnerV2";
import type { CheckpointEnvelopeV2 } from "../../src/lib/cardano/v2/envelope";

const H = (n: number) => String(n).padStart(2, "0").repeat(32);
const ENV = { marker: "envelope" } as unknown as CheckpointEnvelopeV2;
const PLAN = (n = 1): StepPlan => ({ kind: "mint", txHash: H(n), unsignedTx: `unsigned-${n}`, lotName: "ab".repeat(32), toStage: "Harvested", ttlSlot: 1000, digest: H(90 + n), envelope: ENV, lines: ["Mint lot LOT-1"] });
const OPTS: StepOptions = { dryRun: false, recover: false, resubmit: false, timeoutMs: 30_000, pollMs: 10_000 };

function harness(over: Partial<StepDeps> = {}, journal: StepEntry[] = []) {
  const calls: string[] = [];
  const logs: string[] = [];
  let j: StepJournal = { entries: journal };
  let slot = 100;
  const confirmed = new Set<string>();
  const deps: StepDeps = {
    build: async () => { calls.push("build"); return PLAN(); },
    storePut: async () => { calls.push("store"); return PLAN().digest; },
    sign: async (_tx, expected) => { calls.push("sign"); return `signed-for-${expected.slice(0, 4)}`; },
    submit: async (signed) => { calls.push(`submit:${signed}`); confirmed.add(PLAN().txHash); return PLAN().txHash; },
    tip: async () => ({ slot, height: 1 }),
    txDetail: async (h) => (confirmed.has(h) ? { block: "b", blockHeight: 1, validContract: true } : null),
    verify: async () => { calls.push("verify"); return { ok: true, lines: ["PASS  everything"] }; },
    journal: { read: () => JSON.parse(JSON.stringify(j)), write: (x) => { calls.push(`journal:${x.entries.map((e) => e.status).join(",")}`); j = JSON.parse(JSON.stringify(x)); } },
    confirm: async () => true,
    log: (l) => logs.push(l),
    sleep: async () => { slot += 400; },
    now: () => "2026-12-04T00:00:00.000Z",
    ...over,
  };
  return { deps, calls, logs, journal: () => j, setSlot: (s: number) => { slot = s; }, confirmed };
}

const entry = (over: Partial<StepEntry> = {}): StepEntry => ({ txHash: H(7), status: "submitted", createdAt: "t", updatedAt: "t", kind: "mint", lotName: "ab".repeat(32), stage: "Harvested", digest: H(97), ttlSlot: 1000, signedTx: "signed-stored", ...over });

test("happy path: build, confirm, store the record, THEN sign, THEN journal, THEN submit, wait, verify", async () => {
  const h = harness();
  assert.equal(await runStep(h.deps, OPTS), 0);
  assert.deepEqual(h.calls.filter((c) => !c.startsWith("journal:confirmed")), ["build", "store", "sign", "journal:prepared", "submit:signed-for-0101", "journal:submitted", "verify"]);
  assert.equal(h.journal().entries.length, 1);
  assert.equal(h.journal().entries[0].status, "confirmed");
  assert.equal(h.journal().entries[0].signedTx, "signed-for-0101");
  assert.ok(h.logs.some((l) => /Lot passport minted/.test(l)) && h.logs.some((l) => /PASS  everything/.test(l)));
});

test("dry run: builds and prints the plan, stores, signs and submits nothing", async () => {
  const h = harness();
  assert.equal(await runStep(h.deps, { ...OPTS, dryRun: true }), 0);
  assert.deepEqual(h.calls, ["build"]);
  assert.ok(h.logs.some((l) => /Dry run: nothing was stored, signed or submitted/.test(l)));
  assert.equal(h.journal().entries.length, 0);
});

test("declining at the prompt stores, signs and submits nothing", async () => {
  const h = harness({ confirm: async () => false });
  assert.equal(await runStep(h.deps, OPTS), 1);
  assert.deepEqual(h.calls, ["build"]);
});

test("a build failure (refused by the rules, wallet not ready) ends before anything is stored", async () => {
  const h = harness({ build: async () => { throw new Error("the factory must receive exactly the weight the estate declared"); } });
  assert.equal(await runStep(h.deps, OPTS), 1);
  assert.deepEqual(h.calls, []);
  assert.ok(h.logs.some((l) => /Could not build the transaction: the factory must receive/.test(l)));
});

test("if the public record cannot be stored, nothing is signed and nothing is journaled", async () => {
  const h = harness({ storePut: async () => { throw new Error("disk full"); } });
  assert.equal(await runStep(h.deps, OPTS), 1);
  assert.ok(!h.calls.includes("sign") && !h.calls.some((c) => c.startsWith("submit")));
  assert.equal(h.journal().entries.length, 0);
  assert.ok(h.logs.some((l) => /could not be stored, so nothing was signed: disk full/.test(l)));
});

test("a store that returns a different digest is refused before signing", async () => {
  const h = harness({ storePut: async () => H(55) });
  assert.equal(await runStep(h.deps, OPTS), 1);
  assert.ok(!h.calls.includes("sign"));
});

test("a signing failure (wrong mnemonic, changed tx id) leaves no journal entry and submits nothing", async () => {
  const h = harness({ sign: async () => { throw new Error("signing changed the transaction id; refusing to continue"); } });
  assert.equal(await runStep(h.deps, OPTS), 1);
  assert.equal(h.journal().entries.length, 0);
  assert.ok(!h.calls.some((c) => c.startsWith("submit")));
});

test("the node rejecting the transaction (4xx) abandons the entry and exits 1; a 429 is not a rejection", async () => {
  const rejecting = harness({ submit: async () => { throw Object.assign(new Error("Transaction rejected (HTTP 400): BadInputsUTxO"), { status: 400 }); } });
  assert.equal(await runStep(rejecting.deps, OPTS), 1);
  assert.equal(rejecting.journal().entries[0].status, "abandoned");
  assert.match(rejecting.journal().entries[0].note!, /BadInputsUTxO/);
  const limited = harness({ submit: async () => { throw Object.assign(new Error("rate limited"), { status: 429 }); } });
  assert.equal(await runStep(limited.deps, OPTS), 2);
  assert.equal(limited.journal().entries[0].status, "prepared", "unknown result: the signed tx stays recoverable");
});

test("an unknown submission result (network error) exits 2, keeps the signed transaction, and says not to repeat the step", async () => {
  const h = harness({ submit: async () => { throw new Error("socket hang up"); } });
  assert.equal(await runStep(h.deps, OPTS), 2);
  assert.equal(h.journal().entries[0].status, "prepared");
  assert.equal(h.journal().entries[0].signedTx, "signed-for-0101");
  assert.ok(h.logs.some((l) => /do not repeat the step first/.test(l)));
});

test("slow block: exit 2, the entry stays submitted, and it says do not repeat", async () => {
  const h = harness({ txDetail: async () => null, sleep: async () => {} }); // never confirms, tip never passes the TTL
  assert.equal(await runStep(h.deps, { ...OPTS, timeoutMs: 20_000 }), 2);
  assert.equal(h.journal().entries[0].status, "submitted");
  assert.ok(h.logs.some((l) => /Do NOT repeat the step/.test(l)));
});

test("expiry (tip past the TTL, never included) abandons the entry and says it is safe to repeat", async () => {
  const h = harness({ txDetail: async () => null });
  h.setSlot(2000);
  assert.equal(await runStep(h.deps, OPTS), 1);
  assert.equal(h.journal().entries[0].status, "abandoned");
  assert.ok(h.logs.some((l) => /expired without being included.*safe to run the step again/.test(l)));
});

test("a failed on-chain verification is reported and exits 2 (after retrying)", async () => {
  let n = 0;
  const h = harness({ verify: async () => { n++; return { ok: false, lines: ["FAIL  payload: mismatch"] }; }, sleep: async () => {} });
  assert.equal(await runStep(h.deps, OPTS), 2);
  assert.ok(n >= 2, "verification was retried");
  assert.ok(h.logs.some((l) => /FAIL  payload: mismatch/.test(l)));
});

test("a step is REFUSED while an earlier one is still open: nothing is built, stored, signed or submitted", async () => {
  const h = harness({ txDetail: async () => null }, [entry()]);
  assert.equal(await runStep(h.deps, OPTS), 1);
  assert.deepEqual(h.calls, []);
  assert.ok(h.logs.some((l) => /still pending.*a new step is NOT started/.test(l)));
});

test("recover: a confirmed earlier step is finished and verified; no new step is started", async () => {
  const h = harness({}, [entry()]);
  h.confirmed.add(H(7));
  assert.equal(await runStep(h.deps, { ...OPTS, recover: true }), 0);
  assert.deepEqual(h.calls.filter((c) => !c.startsWith("journal")), ["verify"]);
  assert.equal(h.journal().entries[0].status, "confirmed");
  // and a normal run after it only reports that the earlier step finished
  const again = harness({}, [entry({ status: "prepared" })]);
  again.confirmed.add(H(7));
  assert.equal(await runStep(again.deps, OPTS), 0);
  assert.ok(!again.calls.includes("build"));
  assert.ok(again.logs.some((l) => /earlier step is finished/.test(l)));
});

test("recover: an expired entry is abandoned and the way is clear for a new step", async () => {
  const h = harness({}, [entry({ ttlSlot: 50 })]);
  assert.equal(await runStep(h.deps, { ...OPTS, recover: true }), 0);
  assert.equal(h.journal().entries[0].status, "abandoned");
  const next = harness({}, [entry({ ttlSlot: 50 })]);
  assert.equal(await runStep(next.deps, OPTS), 0);
  assert.ok(next.calls.includes("build") && next.calls.includes("submit:signed-for-0101"));
  assert.equal(next.journal().entries.length, 2);
});

test("recover --resubmit sends the STORED signed bytes (never a re-signed transaction); a refusal is reported", async () => {
  const h = harness({}, [entry({ status: "prepared" })]);
  assert.equal(await runStep(h.deps, { ...OPTS, recover: true, resubmit: true }), 0);
  assert.ok(h.calls.includes("submit:signed-stored"));
  assert.ok(!h.calls.includes("sign"));
  const refused = harness({ txDetail: async () => null, sleep: async () => {}, submit: async () => { throw new Error("BadInputsUTxO"); } }, [entry({ status: "prepared" })]);
  assert.equal(await runStep(refused.deps, { ...OPTS, recover: true, resubmit: true }), 2);
  assert.ok(refused.logs.some((l) => /The node refused the resubmission: BadInputsUTxO/.test(l)));
});

test("recover with nothing open says so", async () => {
  const h = harness();
  assert.equal(await runStep(h.deps, { ...OPTS, recover: true }), 0);
  assert.ok(h.logs.some((l) => /Nothing left to recover/.test(l)));
  assert.deepEqual(h.calls, []);
});

test("secrets never reach the log: only public values are printed", async () => {
  const h = harness({ sign: async (_t, e) => `SIGNEDTX-${e}` });
  await runStep(h.deps, OPTS);
  const all = h.logs.join("\n");
  assert.ok(!/mnemonic|seed phrase|BLOCKFROST|preprod[A-Za-z0-9]{20}/i.test(all));
  assert.ok(!all.includes("SIGNEDTX-"), "the signed bytes are journaled, not printed");
});
