// D4: builds ONE checkpoint transaction ("advance") for an existing lot passport.
//
//   spend  the lot's script UTxO with SpendAction::Advance (Constr 0 [])
//   create exactly one continuing output at the same script address, holding the same NFT,
//          with an inline datum for the next stage
//   sign   with the role wallet for the target stage (Processed=factory, Brokered=broker,
//          Sold=auctioneer, Exported=exporter), using that wallet's own separate collateral UTxO
//
// Like mintTx.ts this is pure with respect to the network: every chain fact (UTxOs, cost models,
// protocol parameters, evaluator) is passed in. The contract and the datum schema are unchanged;
// this file only builds transactions the existing validator accepts.

import { MeshTxBuilder, resolveSlotNo, resolveTxHash, type IEvaluator, type Protocol, type UTxO } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { advanceRedeemer, dataToCbor, decodeLotDatum, LIMITS, lotDatumCbor, sameDatum, type LotDatumFields, type SaleFields } from "./codecs";
import { ADA, estimateLockedLovelace, isPureAda, lovelaceOf } from "./mintTx";
import type { RoleName } from "./script";
import { ROLE_FOR_STAGE, STAGES, type Stage } from "../types";

export const ADVANCE_LIMITS = {
  minCollateralLovelace: 5n * ADA,
  /** collateral is forfeited if the script fails, so never expose a big UTxO */
  maxCollateralLovelace: 10n * ADA,
  maxFeeLovelace: 1n * ADA,
  ttlSeconds: 2 * 60 * 60,
  maxPartyBytes: 64,
} as const;

/** The four roles that sign checkpoints (the estate only mints). */
export const CHECKPOINT_ROLES = ["factory", "broker", "auctioneer", "exporter"] as const;
export type CheckpointRole = (typeof CHECKPOINT_ROLES)[number];

/** The stage after `stage`, or null when it is terminal (Exported). Mirrors rules.next_stage. */
export function nextStageOf(stage: Stage): Stage | null {
  const i = STAGES.indexOf(stage);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : null;
}

/** The role that must sign the checkpoint moving a lot into `stage`. */
export const roleForStage = (stage: Stage): RoleName => ROLE_FOR_STAGE[stage];

export type AdvanceInput = {
  /** free text recorded in this checkpoint's datum; may be empty */
  note: string;
  /** required exactly when the target stage is Sold (demo-manual until the Midnight handoff exists) */
  sale?: SaleFields;
};

const byteLen = (s: string) => Buffer.byteLength(s, "utf8");
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function checkParty(name: string, s: unknown) {
  if (typeof s !== "string" || s.trim().length === 0) throw new Error(`${name} must not be empty`);
  if (byteLen(s) > ADVANCE_LIMITS.maxPartyBytes) throw new Error(`${name} is ${byteLen(s)} bytes; the limit is ${ADVANCE_LIMITS.maxPartyBytes}`);
  if (CONTROL.test(s)) throw new Error(`${name} contains control characters`);
}

/**
 * Builds the datum the lot must carry after this checkpoint, or throws a readable error.
 * Rules mirrored from rules.ak (the validator stays the authority): one stage forward, holder =
 * the signing role's key, origin fields untouched, `sale` required (price > 0) exactly at Sold and
 * carried forward unchanged afterwards.
 */
export function nextDatum(old: LotDatumFields, rolePkh: string, input: AdvanceInput): LotDatumFields {
  const to = nextStageOf(old.stage);
  if (!to) throw new Error(`lot ${old.lotName.slice(0, 12)}… is already ${old.stage}: that is the final stage, nothing can follow it`);
  if (typeof input.note !== "string") throw new Error("note must be a string");
  if (byteLen(input.note) > LIMITS.maxNoteBytes) throw new Error(`note is ${byteLen(input.note)} bytes; the limit is ${LIMITS.maxNoteBytes}`);
  if (CONTROL.test(input.note)) throw new Error("note contains control characters");

  let sale = old.sale;
  if (to === "Sold") {
    if (!input.sale) throw new Error("the Sold checkpoint needs a sale: pass --winner, --price and --auction-id");
    checkParty("sale.winner", input.sale.winner);
    checkParty("sale.auctionId", input.sale.auctionId);
    if (!Number.isSafeInteger(input.sale.priceLkr) || input.sale.priceLkr <= 0) throw new Error("sale.priceLkr must be a positive whole number");
    sale = { winner: input.sale.winner, priceLkr: input.sale.priceLkr, auctionId: input.sale.auctionId };
  } else if (input.sale) {
    throw new Error(`a sale can only be recorded at the Sold checkpoint, not when moving to ${to}`);
  }
  return { ...old, stage: to, holder: rolePkh, note: input.note, sale };
}

/** TypeScript mirror of rules.valid_transition. Empty array means the transition is allowed. */
export function advanceViolations(old: LotDatumFields, next: LotDatumFields, rolePkh: string): string[] {
  const why: string[] = [];
  const to = nextStageOf(old.stage);
  if (!to) return [`${old.stage} is final`];
  if (next.stage !== to) why.push(`stage must move ${old.stage} -> ${to}, not ${next.stage}`);
  const fixed = (d: LotDatumFields) => JSON.stringify([d.lotName, d.estate, d.region, d.grade, d.weightKg, d.harvestDate]);
  if (fixed(old) !== fixed(next)) why.push("origin fields (lot name, estate, region, grade, weight, harvest date) must not change");
  if (next.holder !== rolePkh) why.push("holder must be the signing role's key hash");
  if (to === "Sold") {
    if (!next.sale || !(next.sale.priceLkr > 0)) why.push("the Sold stage needs a sale with a price above zero");
  } else if (JSON.stringify(next.sale) !== JSON.stringify(old.sale)) why.push("sale may only change at the Sold stage");
  return why;
}

export type AdvanceParams = {
  appliedCode: string;
  policyId: string;
  scriptAddress: string;
  /** the role that signs; must equal roleForStage(next stage) */
  role: CheckpointRole;
  roleAddress: string;
  rolePkh: string;
  /** The lot's current script UTxO, holding the NFT and an inline datum. */
  lot: UTxO;
  /** The role wallet's own pure-ADA UTxO, never spent by the transaction. */
  collateral: UTxO;
  /** Other role-wallet UTxOs the builder may use for fee/change. Must not contain the collateral. */
  spendable: UTxO[];
  advance: AdvanceInput;
  evaluator: IEvaluator;
  /** [PlutusV1, PlutusV2, PlutusV3] cost models, fetched strictly from the chain (or defaults in tests). */
  costModels: number[][];
  protocol?: Partial<Protocol>;
  nowMs?: number;
  ttlSlot?: number;
  coinsPerUtxoByte?: bigint;
};

export type BuiltAdvance = {
  unsignedTx: string;
  txHash: string;
  lotName: string;
  assetUnit: string;
  role: CheckpointRole;
  fromStage: Stage;
  toStage: Stage;
  oldDatum: LotDatumFields;
  datum: LotDatumFields; // the new datum
  datumCbor: string;
  lockedLovelace: bigint;
  fee: bigint;
  ttlSlot: number;
  lotInput: { txHash: string; outputIndex: number };
  collateral: { txHash: string; outputIndex: number };
};

const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;

/** Reads the lot passport out of a script UTxO, or throws saying exactly what is wrong with it. */
export function readLotUtxo(lot: UTxO, policyId: string, scriptAddress: string): { datum: LotDatumFields; assetUnit: string } {
  if (lot.output.address !== scriptAddress) throw new Error(`lot UTxO ${ref(lot)} is not at the LotTracker script address`);
  const nfts = lot.output.amount.filter((a) => a.unit !== "lovelace");
  if (nfts.length !== 1 || nfts[0].quantity !== "1" || !nfts[0].unit.startsWith(policyId))
    throw new Error(`lot UTxO ${ref(lot)} must hold exactly one lot NFT of policy ${policyId}`);
  if (!lot.output.plutusData) throw new Error(`lot UTxO ${ref(lot)} has no inline datum`);
  const datum = decodeLotDatum(lot.output.plutusData);
  const assetUnit = nfts[0].unit;
  if (assetUnit !== policyId + datum.lotName) throw new Error("the datum's lot_name does not match the NFT it is attached to");
  return { datum, assetUnit };
}

function checkInputs(p: AdvanceParams) {
  const { collateral } = p;
  if (!(CHECKPOINT_ROLES as readonly string[]).includes(p.role)) throw new Error(`${p.role} cannot sign a checkpoint (the estate only mints)`);
  if (!/^[0-9a-f]{56}$/.test(p.rolePkh)) throw new Error("rolePkh must be 56 lowercase hex characters");
  if (collateral.output.address !== p.roleAddress) throw new Error(`collateral ${ref(collateral)} does not belong to the ${p.role} wallet`);
  if (!isPureAda(collateral)) throw new Error(`collateral ${ref(collateral)} carries tokens; use a pure-ADA UTxO`);
  const c = lovelaceOf(collateral);
  if (c < ADVANCE_LIMITS.minCollateralLovelace) throw new Error(`collateral ${ref(collateral)} has ${c} lovelace; need at least ${ADVANCE_LIMITS.minCollateralLovelace}`);
  if (c > ADVANCE_LIMITS.maxCollateralLovelace)
    throw new Error(`collateral ${ref(collateral)} has ${c} lovelace; keep it at most ${ADVANCE_LIMITS.maxCollateralLovelace} (it is forfeited if a script fails). Run cardano:prepare.`);
  for (const u of p.spendable) {
    if (ref(u) === ref(collateral)) throw new Error("spendable UTxOs must not include the collateral");
    if (u.output.address !== p.roleAddress) throw new Error(`spendable ${ref(u)} is not at the ${p.role} wallet address`);
    if (!isPureAda(u)) throw new Error(`spendable ${ref(u)} carries tokens; offer pure-ADA UTxOs only`);
  }
  if (p.spendable.length === 0) throw new Error(`the ${p.role} wallet has no pure-ADA UTxO to pay the fee. Run cardano:prepare / cardano:fund.`);
}

export async function buildAdvanceTx(p: AdvanceParams): Promise<BuiltAdvance> {
  checkInputs(p);
  const { datum: oldDatum, assetUnit } = readLotUtxo(p.lot, p.policyId, p.scriptAddress);
  const datum = nextDatum(oldDatum, p.rolePkh, p.advance);
  const needed = roleForStage(datum.stage);
  if (needed !== p.role)
    throw new Error(`moving ${oldDatum.stage} -> ${datum.stage} must be signed by the ${needed}, not the ${p.role}`);
  const why = advanceViolations(oldDatum, datum, p.rolePkh);
  if (why.length) throw new Error(`refusing to build: ${why.join("; ")}`);

  const datumCbor = lotDatumCbor(datum);
  const redeemerCbor = dataToCbor(advanceRedeemer());
  // the datum can grow (note, sale), so the continuing output may need more ADA than the input held
  const lockedLovelace = [lovelaceOf(p.lot), estimateLockedLovelace(datumCbor, p.coinsPerUtxoByte)].reduce((a, b) => (a > b ? a : b));

  const now = p.nowMs ?? Date.now();
  const ttlSlot = p.ttlSlot ?? Number(resolveSlotNo("preprod", now + ADVANCE_LIMITS.ttlSeconds * 1000));

  const builder = new MeshTxBuilder({ evaluator: p.evaluator });
  builder.setCostModels(p.costModels);
  if (p.protocol) builder.protocolParams(p.protocol);

  builder
    .spendingPlutusScriptV3()
    .txIn(p.lot.input.txHash, p.lot.input.outputIndex, p.lot.output.amount, p.lot.output.address, 0)
    .txInInlineDatumPresent()
    .txInRedeemerValue(redeemerCbor, "CBOR")
    .txInScript(p.appliedCode)
    .txOut(p.scriptAddress, [
      { unit: assetUnit, quantity: "1" },
      { unit: "lovelace", quantity: lockedLovelace.toString() },
    ])
    .txOutInlineDatumValue(datumCbor, "CBOR")
    .requiredSignerHash(p.rolePkh)
    .txInCollateral(p.collateral.input.txHash, p.collateral.input.outputIndex, p.collateral.output.amount, p.collateral.output.address)
    .invalidHereafter(ttlSlot)
    .changeAddress(p.roleAddress)
    .selectUtxosFrom(p.spendable);

  const unsignedTx = await builder.complete();
  const txHash = resolveTxHash(unsignedTx);

  const built: BuiltAdvance = {
    unsignedTx,
    txHash,
    lotName: oldDatum.lotName,
    assetUnit,
    role: p.role,
    fromStage: oldDatum.stage,
    toStage: datum.stage,
    oldDatum,
    datum,
    datumCbor,
    lockedLovelace,
    fee: BigInt(builder.meshTxBuilderBody.fee ?? "0"),
    ttlSlot,
    lotInput: { txHash: p.lot.input.txHash, outputIndex: p.lot.input.outputIndex },
    collateral: { txHash: p.collateral.input.txHash, outputIndex: p.collateral.input.outputIndex },
  };
  assertAdvanceTxSafe(built, p);
  return built;
}

// cardano-sdk Hash objects expose their hex through toCore(); plain strings pass through.
const hexOf = (h: any): string => String(typeof h === "string" ? h : typeof h?.toCore === "function" ? h.toCore() : h.value?.()).toLowerCase();
const arr = <T>(x: any): T[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values ? x.values() : x));

export type SafetyParams = Pick<AdvanceParams, "policyId" | "scriptAddress" | "roleAddress" | "rolePkh" | "lot" | "spendable" | "collateral">;

/**
 * Defence in depth: re-reads the *serialised* transaction (not the builder's own bookkeeping) and
 * refuses anything that is not exactly the intended checkpoint. Throws with a specific reason.
 */
export function assertAdvanceTxSafe(b: BuiltAdvance, p: SafetyParams): void {
  const tx: any = deserializeTx(b.unsignedTx);
  const body: any = tx.body();
  const fail = (why: string): never => {
    throw new Error(`refusing to use the built transaction: ${why}`);
  };

  // inputs: exactly one script input (the lot), the rest only wallet UTxOs we offered
  const lotRef = ref(p.lot);
  const offered = new Map(p.spendable.map((u) => [ref(u), u]));
  const inputs = arr<any>(body.inputs()).map((i) => `${i.transactionId()}#${i.index()}`);
  if (inputs.filter((i) => i === lotRef).length !== 1) fail("the lot's script UTxO is not spent exactly once");
  for (const i of inputs) {
    if (i === lotRef) continue;
    const u = offered.get(i);
    if (!u) fail(`unexpected input ${i}`);
    else if (u.output.address !== p.roleAddress) fail(`input ${i} is not at the signing role's wallet`);
  }
  if (inputs.length !== new Set(inputs).size) fail("duplicate inputs");
  const col = arr<any>(body.collateral()).map((i) => `${i.transactionId()}#${i.index()}`);
  const wantedCol = `${b.collateral.txHash}#${b.collateral.outputIndex}`;
  if (wantedCol !== ref(p.collateral)) fail("collateral is not the prepared collateral UTxO");
  if (col.length !== 1 || col[0] !== wantedCol) fail("collateral is not the prepared collateral UTxO");
  if (inputs.includes(wantedCol)) fail("the collateral UTxO is also an input");
  const colRet = body.collateralReturn?.();
  if (colRet && colRet.address().toBech32() !== p.roleAddress) fail("the collateral return goes somewhere other than the signing role's wallet");

  // nothing minted, burned, certified or withdrawn; no reference inputs
  const mint = body.mint?.();
  if (mint && mint.size > 0) fail("the transaction mints or burns tokens");
  if (arr(body.certs?.()).length > 0) fail("the transaction carries certificates");
  const wd = body.withdrawals?.();
  if (wd && wd.size > 0) fail("the transaction withdraws rewards");
  if (arr(body.referenceInputs?.()).length > 0) fail("the transaction has reference inputs");

  // outputs: exactly one at the script address, holding exactly the NFT, with exactly the intended inline datum
  const outs = arr<any>(body.outputs());
  const atScript = outs.filter((o) => o.address().toBech32() === p.scriptAddress);
  if (atScript.length !== 1) fail(`expected exactly 1 output at the LotTracker script address, found ${atScript.length}`);
  const cont = atScript[0];
  const ma: Map<string, bigint> | undefined = cont.amount().multiasset();
  if (!ma || ma.size !== 1 || ma.get(b.assetUnit) !== 1n) fail("the continuing output must hold exactly the one lot NFT");
  if (b.assetUnit !== (p.lot.output.amount.find((a) => a.unit !== "lovelace")?.unit ?? "")) fail("the NFT being carried is not the lot's NFT");
  const d = cont.datum();
  const inline = d && d.kind && d.asInlineData ? d.asInlineData() : undefined;
  if (!inline) fail("the continuing output has no inline datum");
  const inlineCbor = inline.toCbor().toLowerCase();
  if (inlineCbor !== b.datumCbor.toLowerCase()) fail("the on-chain datum differs from the intended datum");
  const nextOnChain = decodeLotDatum(inlineCbor);
  if (!sameDatum(nextOnChain, b.datum)) fail("the serialised datum does not decode to the intended datum");
  const violations = advanceViolations(b.oldDatum, nextOnChain, p.rolePkh);
  if (violations.length) fail(violations.join("; "));
  if (BigInt(cont.amount().coin()) !== b.lockedLovelace) fail("unexpected ADA locked with the NFT");
  for (const o of outs) {
    if (o === cont) continue;
    if (o.address().toBech32() !== p.roleAddress) fail("an extra output pays an address that is not the signing role's wallet");
    if ((o.amount().multiasset()?.size ?? 0) > 0) fail("an extra output carries tokens");
  }

  // exactly one redeemer: Advance on the spend of the lot
  const reds = arr<any>(tx.witnessSet().redeemers?.());
  if (reds.length !== 1) fail(`expected exactly 1 redeemer, found ${reds.length}`);
  if (reds[0].data().toCbor().toLowerCase() !== dataToCbor(advanceRedeemer()).toLowerCase()) fail("the redeemer is not SpendAction::Advance");

  // signers, fee, ttl, script data
  const signers = arr<any>(body.requiredSigners()).map(hexOf);
  if (signers.length !== 1 || signers[0] !== p.rolePkh) fail("required signers must be exactly the signing role's key");
  if (BigInt(body.fee()) > ADVANCE_LIMITS.maxFeeLovelace) fail(`fee ${body.fee()} is above the ${ADVANCE_LIMITS.maxFeeLovelace} safety limit`);
  if (body.ttl() === undefined || Number(body.ttl()) !== b.ttlSlot) fail("the transaction has no TTL (or the wrong one)");
  if (!body.scriptDataHash()) fail("missing script data hash");
}
