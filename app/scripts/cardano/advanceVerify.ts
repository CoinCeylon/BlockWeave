// On-chain verification of checkpoints. Reads only (strict Blockfrost client).
//   verifyAdvance  one checkpoint transaction, against what we intended to submit
//   verifyJourney  the lot's whole history: every transaction that touched the NFT, in order
// Every check is independent and reported; "verified" means ALL pass.
import { advanceViolations, nextStageOf, roleForStage } from "../../src/lib/cardano/advanceTx";
import { decodeLotDatum, sameDatum, type LotDatumFields } from "../../src/lib/cardano/codecs";
import type { RoleName } from "../../src/lib/cardano/script";
import type { Check, LotReader } from "./mintVerify";

export type AdvanceVerifyContext = {
  policyId: string;
  scriptAddress: string;
  /** registered key hash per role (from the deployment manifest) */
  roleKeys: Record<RoleName, string>;
};

export type AdvanceExpectation = {
  txHash: string;
  lotName: string;
  role: RoleName;
  lotInput: { txHash: string; outputIndex: number };
  collateral?: { txHash: string; outputIndex: number };
  oldDatum: LotDatumFields;
  datum: LotDatumFields;
};

export type AdvanceReport = { ok: boolean; txHash: string; checks: Check[] };

const ref = (i: { txHash: string; outputIndex: number }) => `${i.txHash}#${i.outputIndex}`;

export async function verifyAdvance(reader: LotReader, ctx: AdvanceVerifyContext, e: AdvanceExpectation): Promise<AdvanceReport> {
  const unit = ctx.policyId + e.lotName;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  // 1. the transaction: in a block, scripts validated
  const detail = await reader.txDetail(e.txHash);
  add("transaction is in a block and its scripts validated", !!detail && detail.validContract, detail ? `block ${detail.block} (height ${detail.blockHeight})` : "not on chain");
  if (!detail) return { ok: false, txHash: e.txHash, checks };

  // 2. what it spent and created
  const tx = await reader.txUtxos(e.txHash);
  if (!tx) {
    add("transaction inputs and outputs are readable", false, `no UTxO data for ${e.txHash}`);
    return { ok: false, txHash: e.txHash, checks };
  }
  const spent = tx.inputs.filter((i) => !i.collateral);
  add("spent the expected lot UTxO", spent.some((i) => i.txHash === e.lotInput.txHash && i.outputIndex === e.lotInput.outputIndex), ref(e.lotInput));
  const scriptInputs = spent.filter((i) => i.address === ctx.scriptAddress);
  add("exactly one script input (one lot per transaction)", scriptInputs.length === 1, `${scriptInputs.length} input(s) at the script address`);
  if (e.collateral) {
    const c = e.collateral;
    add("collateral was declared and never spent", tx.inputs.some((i) => i.collateral && i.txHash === c.txHash && i.outputIndex === c.outputIndex) && !spent.some((i) => i.txHash === c.txHash && i.outputIndex === c.outputIndex), ref(c));
  }
  const carrying = tx.outputs.filter((o) => !o.collateral && o.amount.some((a) => a.unit === unit));
  add("exactly one output carries the NFT", carrying.length === 1, `${carrying.length} output(s)`);
  const out = carrying[0];
  add("the NFT output is at the script address", !!out && out.address === ctx.scriptAddress, out ? out.address : "none");
  add("that output holds exactly one NFT and nothing else but ADA", !!out && out.amount.filter((a) => a.unit !== "lovelace").length === 1 && out.amount.find((a) => a.unit === unit)?.quantity === "1", out ? out.amount.map((a) => `${a.quantity} ${a.unit.slice(0, 16)}`).join(", ") : "none");
  const atScript = tx.outputs.filter((o) => !o.collateral && o.address === ctx.scriptAddress);
  add("exactly one output at the script address", atScript.length === 1, `${atScript.length} output(s)`);

  // 3. the datum it wrote
  let written: LotDatumFields | null = null;
  if (out?.inlineDatum) {
    try { written = decodeLotDatum(out.inlineDatum); } catch { /* reported below */ }
  }
  add("continuing output has an inline datum that decodes as a LotDatum", !!written, written ? `stage ${written.stage}, holder ${written.holder.slice(0, 12)}…` : "missing or undecodable");
  if (written) {
    add("datum equals the datum we submitted", sameDatum(written, e.datum), "field-by-field comparison");
    const why = advanceViolations(e.oldDatum, written, ctx.roleKeys[e.role]);
    add("transition is exactly one stage forward, origin unchanged, holder is the role key", why.length === 0, why.join("; ") || `${e.oldDatum.stage} -> ${written.stage}`);
    add(`holder is the registered ${e.role} key`, written.holder === ctx.roleKeys[e.role], written.holder);
    add(`signed by the right role for ${written.stage}`, roleForStage(written.stage) === e.role, `${written.stage} needs the ${roleForStage(written.stage)}`);
  }

  // 4. it really continued from the previous recorded state
  const parent = await reader.txUtxos(e.lotInput.txHash);
  const parentOut = parent?.outputs.find((o) => o.outputIndex === e.lotInput.outputIndex);
  let parentDatum: LotDatumFields | null = null;
  if (parentOut?.inlineDatum) {
    try { parentDatum = decodeLotDatum(parentOut.inlineDatum); } catch { /* reported below */ }
  }
  add("the spent UTxO carried the previous datum we built on", !!parentDatum && sameDatum(parentDatum, e.oldDatum), parentDatum ? `stage ${parentDatum.stage}` : "previous output unreadable");

  // 5. the asset: still one NFT, never minted again or burned, and this tx is in its history
  const asset = await reader.assetInfo(unit);
  add("NFT supply is still exactly 1, minted once, never burned", !!asset && asset.quantity === 1n && asset.mintOrBurnCount === 1, asset ? `quantity ${asset.quantity}, mint_or_burn_count ${asset.mintOrBurnCount}` : "asset not found");
  const hist = await reader.assetTransactions(unit);
  const at = hist.findIndex((h) => h.txHash === e.txHash);
  add("asset history contains this checkpoint after the mint", at > 0, at > 0 ? `position ${at + 1} of ${hist.length}` : at === 0 ? "it is listed first (that is the mint)" : "not in the history yet");

  // 6. where the NFT is now
  const holders = await reader.addressUtxosWithAsset(ctx.scriptAddress, unit);
  add("NFT is locked at the script address in exactly one UTxO", holders.length === 1, `${holders.length} UTxO(s)`);
  if (holders.length === 1) {
    const h = holders[0];
    if (h.input.txHash === e.txHash) {
      let now: LotDatumFields | null = null;
      try { now = h.output.plutusData ? decodeLotDatum(h.output.plutusData) : null; } catch { /* below */ }
      add("current on-chain datum is this checkpoint's datum", !!now && sameDatum(now, e.datum), now ? `stage ${now.stage}` : "undecodable");
    } else {
      add("lot has moved on since this checkpoint (a later transaction exists)", true, `NFT now in ${h.input.txHash.slice(0, 12)}…`);
    }
  }
  return { ok: checks.every((c) => c.ok), txHash: e.txHash, checks };
}

export type JourneyStep = { txHash: string; stage: LotDatumFields["stage"]; holder: string; role: RoleName | null; note: string; blockHeight: number };
export type JourneyReport = { ok: boolean; unit: string; checks: Check[]; steps: JourneyStep[] };

/**
 * Walks every transaction that touched the NFT (oldest first). The first is the mint; each later one
 * must be a valid one-stage-forward checkpoint by the registered role for that stage, and the first
 * output of each must carry the datum the next one spent.
 */
export async function verifyJourney(reader: LotReader, ctx: AdvanceVerifyContext, lotName: string): Promise<JourneyReport> {
  const unit = ctx.policyId + lotName;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const steps: JourneyStep[] = [];
  const keyRole = (k: string): RoleName | null => (Object.entries(ctx.roleKeys).find(([, v]) => v === k)?.[0] as RoleName | undefined) ?? null;

  const hist = await reader.assetTransactions(unit);
  if (hist.length === 0) {
    add("asset has a history", false, `no transactions for ${unit}`);
    return { ok: false, unit, checks, steps };
  }

  let prev: LotDatumFields | null = null;
  let prevRef: { txHash: string; outputIndex: number } | null = null;
  for (let n = 0; n < hist.length; n++) {
    const h = hist[n];
    const label = n === 0 ? "mint" : `checkpoint ${n}`;
    const tx = await reader.txUtxos(h.txHash);
    const detail = await reader.txDetail(h.txHash);
    if (!tx || !detail) { add(`${label}: transaction is readable`, false, h.txHash); continue; }
    add(`${label}: scripts validated`, detail.validContract, `tx ${h.txHash.slice(0, 16)}…`);
    const outs = tx.outputs.filter((o) => !o.collateral && o.amount.some((a) => a.unit === unit));
    const out = outs.length === 1 ? outs[0] : undefined;
    let d: LotDatumFields | null = null;
    if (out?.inlineDatum) { try { d = decodeLotDatum(out.inlineDatum); } catch { /* below */ } }
    if (!out || out.address !== ctx.scriptAddress || !d) { add(`${label}: one script output with a readable datum`, false, `${outs.length} NFT output(s)`); continue; }
    steps.push({ txHash: h.txHash, stage: d.stage, holder: d.holder, role: keyRole(d.holder), note: d.note, blockHeight: h.blockHeight });

    if (n === 0) {
      add("mint: starts as Harvested, held by the estate", d.stage === "Harvested" && d.holder === d.estate && d.estate === ctx.roleKeys.estate && d.sale === null, `stage ${d.stage}`);
    } else if (prev) {
      add(`${label}: spent the previous state`, tx.inputs.some((i) => !i.collateral && prevRef && i.txHash === prevRef.txHash && i.outputIndex === prevRef.outputIndex), prevRef ? `${prevRef.txHash.slice(0, 12)}…#${prevRef.outputIndex}` : "");
      const why = advanceViolations(prev, d, d.holder);
      add(`${label}: one stage forward (${prev.stage} -> ${d.stage}), origin unchanged`, why.length === 0, why.join("; ") || "ok");
      const need = nextStageOf(prev.stage) ? roleForStage(nextStageOf(prev.stage)!) : null;
      add(`${label}: held by the registered ${need ?? "?"} key`, !!need && d.holder === ctx.roleKeys[need], keyRole(d.holder) ?? "unregistered key");
    }
    prev = d;
    prevRef = { txHash: h.txHash, outputIndex: out.outputIndex };
  }

  // the NFT's present UTxO is the last step's output
  const holders = await reader.addressUtxosWithAsset(ctx.scriptAddress, unit);
  add("NFT is in exactly one UTxO at the script address", holders.length === 1, `${holders.length} UTxO(s)`);
  if (holders.length === 1 && prevRef) add("that UTxO is the last transaction's output", holders[0].input.txHash === prevRef.txHash && holders[0].input.outputIndex === prevRef.outputIndex, `${holders[0].input.txHash.slice(0, 12)}…#${holders[0].input.outputIndex}`);
  return { ok: checks.every((c) => c.ok), unit, checks, steps };
}
