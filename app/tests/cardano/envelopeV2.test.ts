// Schema v2 checkpoint envelope, digests and the payload store: pinned cross-environment vectors, the wire mapping,
// "every field is bound by the digest", verification against the datum, and the content-addressed stores.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STAGES } from "../../src/lib/types";
import { canonicalize, digestOfCanonical } from "../../src/lib/cardano/v2/canonical";
import {
  MAX_EVIDENCE_COMMITMENTS, buildEnvelope, checkpointDigest, envelopeCanonical, envelopeProblems, groupFromWire, groupOf, groupToWire, verifyCheckpointPayload,
  type CheckpointEnvelopeV2, type OutRef,
} from "../../src/lib/cardano/v2/envelope";
import { MemoryPayloadStore, PayloadCorruptError, decodeFromStore, encodeForStore } from "../../src/lib/cardano/v2/payloadStore";
import { FilePayloadStore } from "../../src/lib/cardano/v2/payloadStoreFile";
import { ALL, midnightSold, bulkExported } from "./v2Fixtures";
import { EVENT_AT, POLICY_ID, SEED, buildChain, prevRef, type Link } from "./envelopeFixtures";

const pinned: { stage: string; canonical: string; digest: string }[] = JSON.parse(fs.readFileSync(path.resolve(__dirname, "fixtures/envelope-v2-digests.json"), "utf8"));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

let chain: Link[];
const getChain = async () => (chain ??= await buildChain());

// ---- pinned vectors (the same bytes must hash the same in Node and in a browser) -------------------------------------

test("pinned vectors: the five fixture envelopes canonicalise and hash to the committed values", async () => {
  const c = await getChain();
  assert.equal(pinned.length, 5);
  c.forEach((l, i) => {
    assert.equal(pinned[i].stage, l.stage);
    assert.equal(l.canonical, pinned[i].canonical, `${l.stage}: canonical JSON changed`);
    assert.equal(l.digest, pinned[i].digest, `${l.stage}: digest changed`);
  });
});

test("pinned vectors: the committed digest is the domain-separated SHA-256 of the committed canonical text", async () => {
  for (const p of pinned) assert.equal(await digestOfCanonical(p.canonical), p.digest);
});

// ---- wire mapping -----------------------------------------------------------------------------------------------------

test("wire form: every group of every fixture round-trips, and the wire is all strings", () => {
  for (const make of Object.values(ALL)) {
    const d = make();
    for (const stage of STAGES) {
      const g = groupOf(d, stage);
      if (!g) continue;
      const wire = groupToWire(stage, g);
      for (const v of Object.values(wire)) assert.ok(v === null || typeof v === "string");
      assert.deepEqual(groupFromWire(stage, wire), g, `${stage}`);
    }
  }
});

test("wire form: quantities are decimal strings, dates are ISO dates, instants carry milliseconds, constants are explicit", () => {
  const d = ALL.exported();
  const origin = groupToWire("Harvested", d.origin);
  assert.equal(origin.greenLeafWeightG, "500000");
  assert.match(origin.harvestDate as string, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(origin.originCountry, "LK");
  const sale = groupToWire("Sold", d.sale!);
  assert.equal(sale.totalSaleMinor, "13750000");
  assert.equal(sale.winningPriceMinorPerKg, "125000");
  assert.match(sale.auctionFinalizedAt as string, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(sale.currency, "LKR");
  assert.equal(sale.priceBasis, "per-kg");
  assert.equal(sale.midnightAuctionId, null);
  assert.equal(groupToWire("Sold", midnightSold().sale!).midnightAuctionId, "MN-AUCTION-1");
  assert.equal(groupToWire("Exported", bulkExported().export!).packagingType, "Bulk");
  assert.match(groupToWire("Exported", d.export!).actualShipmentDate as string, /^\d{4}-\d{2}-\d{2}$/);
});

test("wire form: a quantity above 2^53 survives (it is a string, not a number)", () => {
  const d = ALL.sold();
  const big = { ...d.sale!, totalSaleMinor: 10n ** 27n };
  assert.equal(groupToWire("Sold", big).totalSaleMinor, "1000000000000000000000000000");
  assert.equal((groupFromWire("Sold", groupToWire("Sold", big)) as typeof big).totalSaleMinor, 10n ** 27n);
});

test("wire form: parsing is strict (unknown, missing and wrongly typed fields, bad numbers, dates and constants)", () => {
  const good = groupToWire("Processed", ALL.processed().processing!);
  const bad = (mut: (w: Record<string, string | null>) => void, re: RegExp) => {
    const w = { ...good };
    mut(w);
    assert.throws(() => groupFromWire("Processed", w), re);
  };
  bad((w) => { w.extra = "x"; }, /unexpected field "extra"/);
  bad((w) => { delete w.teaGrade; }, /missing field "teaGrade"/);
  for (const n of ["12.5", "01", "1e3", "+5", " 5", "", "0x10", "five"]) bad((w) => { w.madeTeaWeightG = n; }, /decimal integer string/);
  bad((w) => { w.madeTeaWeightG = null; }, /decimal integer string/);
  bad((w) => { w.manufacturingDate = "2026-02-30"; }, /real calendar date/);
  bad((w) => { w.manufacturingDate = "25/11/2026"; }, /YYYY-MM-DD/);
  bad((w) => { w.teaGrade = null; }, /expected a string/);
  const sale = groupToWire("Sold", ALL.sold().sale!);
  assert.throws(() => groupFromWire("Sold", { ...sale, currency: "USD" }), /currency must be "LKR"/);
  assert.throws(() => groupFromWire("Sold", { ...sale, priceBasis: "per-lb" }), /priceBasis must be "per-kg"/);
  assert.throws(() => groupFromWire("Sold", { ...sale, auctionFinalizedAt: "2026-11-30T10:00:00Z" }), /ISO 8601 UTC instant with milliseconds/);
  assert.throws(() => groupFromWire("Sold", { ...sale, auctionFinalizedAt: "2026-02-30T10:00:00.000Z" }), /not a real instant|not an ISO/);
  assert.throws(() => groupFromWire("Harvested", { ...groupToWire("Harvested", ALL.harvested().origin), originCountry: "DE" }), /originCountry must be "LK"/);
});

// ---- building and validating envelopes ----------------------------------------------------------------------------------

test("an envelope names the right role, previous stage and participant, and only the mint has a seed", async () => {
  const c = await getChain();
  const roles = ["Estate", "Factory", "Broker", "Auctioneer", "Exporter"];
  const participants = ["EST-DEMO-001", "FAC-DEMO-001", "BRO-DEMO-001", "AUC-DEMO-001", "EXP-DEMO-001"];
  c.forEach((l, i) => {
    const e = l.envelope;
    assert.equal(e.role, roles[i]);
    assert.equal(e.participantId, participants[i]);
    assert.equal(e.nextStage, STAGES[i]);
    assert.equal(e.previousStage, i === 0 ? null : STAGES[i - 1]);
    assert.equal(e.eventAt, EVENT_AT[i]);
    assert.equal(e.declarationVersion, "2.0");
    assert.equal(e.schemaVersion, 2);
    assert.equal(e.network, "preprod");
    assert.equal(e.assetId, POLICY_ID + l.datum.lotName);
    if (i === 0) { assert.equal(e.previousOutRef, null); assert.deepEqual(e.seedOutRef, SEED); }
    else { assert.deepEqual(e.previousOutRef, prevRef(i)); assert.ok(!("seedOutRef" in e)); }
    assert.deepEqual(envelopeProblems(e), []);
  });
  assert.equal(c[1].envelope.evidenceCommitments.length, 1);
});

test("envelope refusals: every malformed field is reported", async () => {
  const base = (await getChain())[1].envelope;
  const cases: [string, (e: CheckpointEnvelopeV2) => void, RegExp][] = [
    ["schema version", (e) => { (e as any).schemaVersion = 1; }, /schemaVersion/],
    ["network", (e) => { (e as any).network = "mainnet"; }, /network/],
    ["asset id length", (e) => { e.assetId = e.assetId.slice(2); }, /assetId/],
    ["asset id uppercase", (e) => { e.assetId = e.assetId.toUpperCase(); }, /assetId/],
    ["empty lot id", (e) => { e.lotId = ""; }, /lotId/],
    ["non-NFC lot id", (e) => { e.lotId = "Cafe" + String.fromCharCode(0x301); }, /lotId/],
    ["unknown stage", (e) => { (e as any).nextStage = "Done"; }, /nextStage/],
    ["wrong role", (e) => { (e as any).role = "Broker"; }, /role for Processed is Factory/],
    ["wrong previous stage", (e) => { (e as any).previousStage = "Brokered"; }, /previousStage must be Harvested/],
    ["no previous output", (e) => { e.previousOutRef = null; }, /previous output reference/],
    ["previous output with a short hash", (e) => { e.previousOutRef = { txHash: "11", outputIndex: 0 }; }, /previous output reference/],
    ["previous output with a negative index", (e) => { e.previousOutRef = { txHash: "11".repeat(32), outputIndex: -1 }; }, /previous output reference/],
    ["previous output with an extra key", (e) => { e.previousOutRef = { txHash: "11".repeat(32), outputIndex: 0, extra: 1 } as unknown as OutRef; }, /previous output reference/],
    ["a seed on a checkpoint", (e) => { e.seedOutRef = SEED; }, /only a mint carries a seedOutRef/],
    ["participant differs from the group", (e) => { e.participantId = "SOMEONE-ELSE"; }, /participantId must equal/],
    ["signer not a key hash", (e) => { e.signerKeyHash = "zz"; }, /signerKeyHash/],
    ["event time without milliseconds", (e) => { e.eventAt = "2026-11-26T09:00:00Z"; }, /eventAt/],
    ["event time not a real instant", (e) => { e.eventAt = "2026-02-30T09:00:00.000Z"; }, /eventAt/],
    ["event time with an offset", (e) => { e.eventAt = "2026-11-26T09:00:00.000+05:30"; }, /eventAt/],
    ["declaration version", (e) => { (e as any).declarationVersion = "1.0"; }, /declarationVersion/],
    ["too many evidence commitments", (e) => { e.evidenceCommitments = Array.from({ length: MAX_EVIDENCE_COMMITMENTS + 1 }, () => ({ kind: "k", digestAlgorithm: "SHA-256" as const, digestHex: "a1".repeat(32) })); }, /at most 16/],
    ["commitment with a short digest", (e) => { e.evidenceCommitments = [{ kind: "k", digestAlgorithm: "SHA-256", digestHex: "a1" }]; }, /digestHex/],
    ["commitment with another algorithm", (e) => { e.evidenceCommitments = [{ kind: "k", digestAlgorithm: "MD5" as unknown as "SHA-256", digestHex: "a1".repeat(32) }]; }, /digestAlgorithm/],
    ["commitment with an empty kind", (e) => { e.evidenceCommitments = [{ kind: "", digestAlgorithm: "SHA-256", digestHex: "a1".repeat(32) }]; }, /kind/],
  ];
  assert.deepEqual(envelopeProblems(base), []);
  for (const [what, mut, re] of cases) {
    const e = clone(base);
    mut(e);
    const problems = envelopeProblems(e);
    assert.ok(problems.some((p) => re.test(p)), `${what}: expected ${re}, got ${JSON.stringify(problems)}`);
    await assert.rejects(checkpointDigest(e), /invalid checkpoint envelope/, what);
  }
  // a mint needs its seed and must not name a previous output
  const mint = clone((await getChain())[0].envelope);
  delete mint.seedOutRef;
  assert.ok(envelopeProblems(mint).some((p) => /seed output reference/.test(p)));
  const mint2 = clone((await getChain())[0].envelope);
  mint2.previousOutRef = prevRef(1);
  assert.ok(envelopeProblems(mint2).some((p) => /no previousOutRef/.test(p)));
});

test("buildEnvelope refuses an invalid envelope itself", () => {
  const d = ALL.harvested();
  assert.throws(() => buildEnvelope({ stage: "Harvested", assetId: "ab", lotId: d.lotId, signerKeyHash: d.holder, eventAt: EVENT_AT[0], group: d.origin, seedOutRef: SEED }), /invalid checkpoint envelope/);
  assert.throws(() => buildEnvelope({ stage: "Processed", assetId: POLICY_ID + d.lotName, lotId: d.lotId, signerKeyHash: d.holder, eventAt: EVENT_AT[1], group: ALL.processed().processing! }), /previous output reference/);
});

// ---- the digest binds every field ------------------------------------------------------------------------------------

/** Every leaf of a JSON value, as a path, so each can be changed in turn. */
function leaves(v: unknown, p: (string | number)[] = []): (string | number)[][] {
  if (v === null || typeof v !== "object") return [p];
  if (Array.isArray(v)) return v.length === 0 ? [p] : v.flatMap((x, i) => leaves(x, [...p, i]));
  return Object.entries(v).flatMap(([k, x]) => leaves(x, [...p, k]));
}
function setAt(root: any, p: (string | number)[], f: (old: unknown) => unknown) {
  let o = root;
  for (const k of p.slice(0, -1)) o = o[k];
  o[p[p.length - 1]] = f(o[p[p.length - 1]]);
}

test("the digest changes when ANY single field of the envelope changes (every leaf is bound)", async () => {
  for (const l of await getChain()) {
    const base = l.digest;
    const paths = leaves(l.envelope);
    assert.ok(paths.length > 20, `${l.stage}: ${paths.length} leaves`);
    for (const p of paths) {
      const e = clone(l.envelope) as any;
      setAt(e, p, (old) => (typeof old === "string" ? old + "x" : typeof old === "number" ? old + 1 : old === null ? "x" : Array.isArray(old) ? [...old, "x"] : old));
      assert.notEqual(await digestOfCanonical(canonicalize(e)), base, `${l.stage}: changing ${p.join(".")} did not change the digest`);
    }
  }
});

test("the digest ignores key order and whitespace, and is deterministic", async () => {
  for (const l of await getChain()) {
    const reversed = JSON.parse(JSON.stringify(l.envelope, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)));
    assert.deepEqual(Object.keys(reversed), Object.keys(l.envelope).reverse());
    assert.equal(await checkpointDigest(reversed), l.digest);
    assert.equal(await checkpointDigest(JSON.parse(JSON.stringify(l.envelope, null, 4))), l.digest);
  }
});

test("distinct checkpoints have distinct digests and the same content always has the same one", async () => {
  const c = await getChain();
  assert.equal(new Set(c.map((l) => l.digest)).size, 5);
  const again = await buildChain();
  assert.deepEqual(again.map((l) => l.digest), c.map((l) => l.digest));
});

// ---- verification against the chain ----------------------------------------------------------------------------------

const input = (l: Link, i: number, over: Partial<Parameters<typeof verifyCheckpointPayload>[0]> = {}) => ({
  envelope: l.envelope, checkpointIndex: i, datumAfter: l.datum, policyId: POLICY_ID,
  previousOutRef: i === 0 ? null : prevRef(i), ...(i === 0 ? { seedOutRef: SEED } : {}), ...over,
});

test("verification: every checkpoint of the fixture lot verifies against its datum and the outputs it spent", async () => {
  const c = await getChain();
  for (let i = 0; i < 5; i++) assert.deepEqual(await verifyCheckpointPayload(input(c[i], i)), { status: "verified", problems: [] }, c[i].stage);
});

test("verification: a missing payload is 'unavailable', never verified", async () => {
  const c = await getChain();
  const r = await verifyCheckpointPayload(input(c[2], 2, { envelope: null }));
  assert.equal(r.status, "unavailable");
});

test("verification: a payload that does not match the chain is a 'mismatch', with the reason", async () => {
  const c = await getChain();
  const wrong = async (what: string, i: number, over: Partial<Parameters<typeof verifyCheckpointPayload>[0]>, re: RegExp) => {
    const r = await verifyCheckpointPayload(input(c[i], i, over));
    assert.equal(r.status, "mismatch", what);
    assert.ok(r.problems.some((p) => re.test(p)), `${what}: expected ${re}, got ${JSON.stringify(r.problems)}`);
  };
  // the stored envelope was edited after the fact
  const edited = clone(c[1].envelope) as any;
  edited.data.madeTeaWeightG = "120000";
  await wrong("edited data", 1, { envelope: edited }, /digest is not the digest recorded on chain/);
  // an envelope whose digest was recomputed after editing, but the datum on chain says something else
  const forged = clone(c[1].envelope) as any;
  forged.data.madeTeaWeightG = "120000";
  forged.data.dispatchNetWeightG = "120000";
  const forgedDigest = await digestOfCanonical(canonicalize(forged));
  await wrong("forged payload with the datum's digest swapped", 1, { envelope: forged, datumAfter: { ...c[1].datum, checkpointDigests: [c[0].digest, forgedDigest] } }, /data differs from the group on chain/);
  // the datum's own group differs
  await wrong("datum group differs", 1, { datumAfter: { ...c[1].datum, processing: { ...c[1].datum.processing!, madeTeaWeightG: 109_999n, dispatchNetWeightG: 109_999n } } }, /data differs from the group on chain|digest/);
  // other binding fields
  await wrong("different policy", 1, { policyId: "cd".repeat(28) }, /different asset/);
  await wrong("different lot id", 1, { datumAfter: { ...c[1].datum, lotId: "OTHER" } }, /different lot id|digest/);
  await wrong("different holder", 1, { datumAfter: { ...c[1].datum, holder: "99".repeat(28) } }, /signer is not the key recorded as holder/);
  await wrong("different previous output", 2, { previousOutRef: prevRef(7) }, /previous output is not the one the checkpoint spent/);
  await wrong("no previous output given", 2, { previousOutRef: null }, /previous output/);
  await wrong("different seed", 0, { seedOutRef: { txHash: "22".repeat(32), outputIndex: 0 } }, /seed output is not the one the mint consumed/);
  await wrong("different seed index", 0, { seedOutRef: { ...SEED, outputIndex: 1 } }, /seed output/);
  // stage mix-ups
  await wrong("an envelope from another stage", 2, { envelope: c[3].envelope }, /different stage|digest/);
  await wrong("datum at another stage", 2, { datumAfter: c[3].datum }, /datum is at Sold|digests/);
  await wrong("wrong checkpoint index", 2, { checkpointIndex: 4 }, /digests|datum is at/);
  await wrong("index out of range", 2, { checkpointIndex: 9 }, /is not a stage/);
  // the datum lost the digest
  await wrong("digest missing from the datum", 1, { datumAfter: { ...c[1].datum, checkpointDigests: [c[0].digest] } }, /expected number of digests/);
  // an envelope that is not even well formed
  const broken = clone(c[1].envelope) as any;
  broken.eventAt = "yesterday";
  await wrong("malformed envelope", 1, { envelope: broken }, /eventAt/);
});

// ---- stores ------------------------------------------------------------------------------------------------------------

async function storeContract(make: () => Promise<{ store: MemoryPayloadStore | FilePayloadStore; corrupt: (digest: string, text: string) => Promise<void>; cleanup: () => void }>) {
  const c = await getChain();
  const { store, corrupt, cleanup } = await make();
  try {
    // empty
    assert.equal(await store.get(c[0].digest), null);
    assert.equal(await store.has(c[0].digest), false);
    // put returns the digest and is idempotent
    for (const l of c) assert.equal(await store.put(l.envelope), l.digest);
    assert.equal(await store.put(c[0].envelope), c[0].digest);
    for (const l of c) {
      assert.equal(await store.has(l.digest), true);
      assert.deepEqual(await store.get(l.digest), l.envelope);
    }
    // a stored payload verifies against the chain
    const back = await store.get(c[3].digest);
    assert.equal((await verifyCheckpointPayload(input(c[3], 3, { envelope: back }))).status, "verified");
    // bad digests never reach a path or a lookup
    for (const bad of ["", "xyz", "../../etc/passwd", "AB".repeat(32), c[0].digest.slice(2), c[0].digest + "00"]) {
      await assert.rejects(store.get(bad), /64 lowercase hex/, bad);
      assert.equal(await store.has(bad), false);
    }
    // an invalid envelope is refused
    const bad = clone(c[1].envelope) as any;
    bad.eventAt = "soon";
    await assert.rejects(store.put(bad), /refusing to store an invalid envelope/);
    // corruption is detected on read, in every shape
    const key = c[1].digest;
    const good = (await encodeForStore(c[1].envelope)).text;
    await corrupt(key, good.replace("120000", "120001").replace("110000", "110001"));
    await assert.rejects(store.get(key), PayloadCorruptError);
    await corrupt(key, "not json");
    await assert.rejects(store.get(key), /not valid JSON/);
    await corrupt(key, JSON.stringify(c[1].envelope, null, 2)); // valid content, not in canonical form
    await assert.rejects(store.get(key), /not stored in canonical form/);
    await corrupt(key, (await encodeForStore(c[2].envelope)).text); // a different, valid envelope under this key
    await assert.rejects(store.get(key), /does not hash to its key/);
    // putting the true content again over a corrupted entry is refused rather than silently "fixing" it
    await assert.rejects(store.put(c[1].envelope), /different payload is already stored/);
    await corrupt(key, good);
    assert.deepEqual(await store.get(key), c[1].envelope);
  } finally { cleanup(); }
}

test("MemoryPayloadStore: put, get, has, bad digests, refusals and corruption detection", async () => {
  await storeContract(async () => {
    const store = new MemoryPayloadStore();
    return { store, corrupt: async (d, t) => store.corrupt(d, t), cleanup: () => {} };
  });
});

test("FilePayloadStore: the same contract on disk, atomic writes, no stray files, no path escape", async () => {
  let dir = "";
  await storeContract(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "teatrail-payloads-"));
    const store = new FilePayloadStore(path.join(dir, "nested", "store"));
    return { store, corrupt: async (d, t) => { fs.writeFileSync(path.join(dir, "nested", "store", `${d}.json`), t, "utf8"); }, cleanup: () => {} };
  });
  const files = fs.readdirSync(path.join(dir, "nested", "store"));
  assert.equal(files.filter((f) => f.endsWith(".tmp")).length, 0, "no temp files left behind");
  assert.ok(files.every((f) => /^[0-9a-f]{64}\.json$/.test(f)));
  assert.equal(files.length, 5);
  assert.deepEqual(fs.readdirSync(dir), ["nested"], "nothing was written outside the store directory");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a file on disk holds exactly the canonical JSON (what the digest was computed over)", async () => {
  const c = await getChain();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teatrail-payloads-"));
  const store = new FilePayloadStore(dir);
  await store.put(c[4].envelope);
  assert.equal(fs.readFileSync(path.join(dir, `${c[4].digest}.json`), "utf8"), envelopeCanonical(c[4].envelope));
  assert.deepEqual(await decodeFromStore(c[4].digest, envelopeCanonical(c[4].envelope)), c[4].envelope);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the browser-facing modules import no Node-only code (the file store is separate)", () => {
  for (const f of ["canonical.ts", "envelope.ts", "payloadStore.ts"]) {
    const src = fs.readFileSync(path.resolve(__dirname, "../../src/lib/cardano/v2", f), "utf8").replace(/\/\/.*$/gm, "");
    assert.ok(!/from "node:|from "fs"|require\(/.test(src), `${f} must stay environment-neutral`);
  }
  const canonical = fs.readFileSync(path.resolve(__dirname, "../../src/lib/cardano/v2/canonical.ts"), "utf8");
  assert.ok(!/from "@meshsdk|Buffer\./.test(canonical), "canonical.ts has no dependencies");
});
