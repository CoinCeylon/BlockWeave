// Schema v2: builds ONE checkpoint transaction for an existing lot passport.
//
//   spend  the lot's script UTxO with SpendAction::Advance
//   create exactly one continuing output at the same script address, holding the same NFT, with the next
//          v2 datum: the next stage, one new group, one new digest, holder = the signing role's key
//   sign   with the role wallet for the target stage, using that wallet's own separate collateral UTxO
//
// Same safety model as the v1 builder (src/lib/cardano/advanceTx.ts). Before anything is built the CHECKPOINT
// RULES are run in TypeScript (v2/rules.ts, a mirror of rules.ak) so a bad checkpoint is refused in words
// instead of failing inside the script; the real validator still evaluates the transaction, and the serialised
// transaction is re-read afterwards.
import { MeshTxBuilder, resolveSlotNo, resolveTxHash, type IEvaluator, type Protocol, type UTxO } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import type { Stage } from "../../types";
import { ADVANCE_LIMITS, nextStageOf, roleForStage, CHECKPOINT_ROLES, type CheckpointRole } from "../advanceTx";
import { advanceRedeemer, dataToCbor } from "../codecs";
import { estimateLockedLovelace, isPureAda, lovelaceOf } from "../mintTx";
import type { Registry } from "../script";
import { decodeLotDatumV2, lotDatumV2Cbor, sameDatumV2 } from "./codecs";
import { checkpointProblems, transitionProblems } from "./rules";
import type { BrokerageV2, ExportV2, LotDatumV2, ProcessingV2, SaleV2 } from "./types";

const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;

/**
 * What the signing role provides: its stage's group, and the digest of its public checkpoint envelope. Exactly
 * one group, and it must be the group of the stage being entered.
 */
export type AdvanceInputV2 = { digest: string } & ({ processing: ProcessingV2 } | { brokerage: BrokerageV2 } | { sale: SaleV2 } | { export: ExportV2 });

const GROUP_FOR_STAGE: Partial<Record<Stage, "processing" | "brokerage" | "sale" | "export">> = {
  Processed: "processing", Brokered: "brokerage", Sold: "sale", Exported: "export",
};

/** The datum the lot must carry after this checkpoint, or throws saying what is wrong with the input. */
export function nextDatumV2(old: LotDatumV2, rolePkh: string, input: AdvanceInputV2): LotDatumV2 {
  const to = nextStageOf(old.stage);
  if (!to) throw new Error(`lot ${old.lotName.slice(0, 12)}… is already ${old.stage}: that is the final stage, nothing can follow it`);
  const want = GROUP_FOR_STAGE[to]!;
  const given = (["processing", "brokerage", "sale", "export"] as const).filter((k) => k in input);
  if (given.length !== 1 || given[0] !== want) throw new Error(`moving ${old.stage} -> ${to} takes exactly the ${want} group, got ${given.length ? given.join(", ") : "none"}`);
  return { ...old, stage: to, holder: rolePkh, [want]: (input as Record<string, unknown>)[want], checkpointDigests: [...old.checkpointDigests, input.digest] } as LotDatumV2;
}

export type AdvanceParamsV2 = {
  appliedCode: string;
  policyId: string;
  scriptAddress: string;
  registry: Registry;
  /** the role that signs; must equal roleForStage(next stage) */
  role: CheckpointRole;
  roleAddress: string;
  rolePkh: string;
  /** The lot's current script UTxO, holding the NFT and an inline v2 datum. */
  lot: UTxO;
  /** The role wallet's own pure-ADA UTxO, never spent by the transaction. */
  collateral: UTxO;
  /** Other role-wallet UTxOs the builder may use for fee/change. Must not contain the collateral. */
  spendable: UTxO[];
  advance: AdvanceInputV2;
  evaluator: IEvaluator;
  costModels: number[][];
  protocol?: Partial<Protocol>;
  nowMs?: number;
  ttlSlot?: number;
  coinsPerUtxoByte?: bigint;
};

export type BuiltAdvanceV2 = {
  unsignedTx: string;
  txHash: string;
  lotName: string;
  assetUnit: string;
  role: CheckpointRole;
  fromStage: Stage;
  toStage: Stage;
  oldDatum: LotDatumV2;
  datum: LotDatumV2;
  datumCbor: string;
  lockedLovelace: bigint;
  fee: bigint;
  ttlSlot: number;
  lotInput: { txHash: string; outputIndex: number };
  collateral: { txHash: string; outputIndex: number };
};

/** Reads the v2 passport out of a script UTxO, or throws saying exactly what is wrong with it. */
export function readLotUtxoV2(lot: UTxO, policyId: string, scriptAddress: string): { datum: LotDatumV2; assetUnit: string } {
  if (lot.output.address !== scriptAddress) throw new Error(`lot UTxO ${ref(lot)} is not at the LotTracker script address`);
  const nfts = lot.output.amount.filter((a) => a.unit !== "lovelace");
  if (nfts.length !== 1 || nfts[0].quantity !== "1" || !nfts[0].unit.startsWith(policyId))
    throw new Error(`lot UTxO ${ref(lot)} must hold exactly one lot NFT of policy ${policyId}`);
  if (!lot.output.plutusData) throw new Error(`lot UTxO ${ref(lot)} has no inline datum`);
  const datum = decodeLotDatumV2(lot.output.plutusData);
  const assetUnit = nfts[0].unit;
  if (assetUnit !== policyId + datum.lotName) throw new Error("the datum's lot_name does not match the NFT it is attached to");
  return { datum, assetUnit };
}

function checkInputs(p: AdvanceParamsV2) {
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

export async function buildAdvanceTxV2(p: AdvanceParamsV2): Promise<BuiltAdvanceV2> {
  checkInputs(p);
  const { datum: oldDatum, assetUnit } = readLotUtxoV2(p.lot, p.policyId, p.scriptAddress);
  const datum = nextDatumV2(oldDatum, p.rolePkh, p.advance);
  const needed = roleForStage(datum.stage);
  if (needed !== p.role) throw new Error(`moving ${oldDatum.stage} -> ${datum.stage} must be signed by the ${needed}, not the ${p.role}`);
  const problems = checkpointProblems(p.registry, oldDatum, datum, [p.rolePkh]);
  if (problems.length) throw new Error(`refusing to build: ${problems.join("; ")}`);

  const datumCbor = lotDatumV2Cbor(datum);
  const redeemerCbor = dataToCbor(advanceRedeemer());
  // the datum grows at every stage, so the continuing output may need more ADA than the input held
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

  const built: BuiltAdvanceV2 = {
    unsignedTx, txHash, lotName: oldDatum.lotName, assetUnit, role: p.role, fromStage: oldDatum.stage, toStage: datum.stage,
    oldDatum, datum, datumCbor, lockedLovelace,
    fee: BigInt(builder.meshTxBuilderBody.fee ?? "0"),
    ttlSlot,
    lotInput: { txHash: p.lot.input.txHash, outputIndex: p.lot.input.outputIndex },
    collateral: { txHash: p.collateral.input.txHash, outputIndex: p.collateral.input.outputIndex },
  };
  assertAdvanceTxSafeV2(built, p);
  return built;
}

// cardano-sdk Hash objects expose their hex through toCore(); plain strings pass through.
const hexOf = (h: any): string => String(typeof h === "string" ? h : typeof h?.toCore === "function" ? h.toCore() : h.value?.()).toLowerCase();
const arr = <T>(x: any): T[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values ? x.values() : x));

export type SafetyParamsV2 = Pick<AdvanceParamsV2, "policyId" | "scriptAddress" | "registry" | "roleAddress" | "rolePkh" | "lot" | "spendable" | "collateral">;

/**
 * Defence in depth: re-reads the SERIALISED transaction (not the builder's own bookkeeping) and refuses anything
 * that is not exactly the intended checkpoint, including a continuing datum that does not decode back to the
 * intended v2 datum or that breaks a contract rule. Throws with a specific reason.
 */
export function assertAdvanceTxSafeV2(b: BuiltAdvanceV2, p: SafetyParamsV2): void {
  const tx: any = deserializeTx(b.unsignedTx);
  const body: any = tx.body();
  const fail = (why: string): never => {
    throw new Error(`refusing to use the built transaction: ${why}`);
  };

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

  const mint = body.mint?.();
  if (mint && mint.size > 0) fail("the transaction mints or burns tokens");
  if (arr(body.certs?.()).length > 0) fail("the transaction carries certificates");
  const wd = body.withdrawals?.();
  if (wd && wd.size > 0) fail("the transaction withdraws rewards");
  if (arr(body.referenceInputs?.()).length > 0) fail("the transaction has reference inputs");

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
  const nextOnChain = decodeLotDatumV2(inlineCbor);
  if (!sameDatumV2(nextOnChain, b.datum)) fail("the serialised datum does not decode to the intended datum");
  const violations = transitionProblems(p.registry, b.oldDatum, nextOnChain, [p.rolePkh]);
  if (violations.length) fail(violations.join("; "));
  if (BigInt(cont.amount().coin()) !== b.lockedLovelace) fail("unexpected ADA locked with the NFT");
  for (const o of outs) {
    if (o === cont) continue;
    if (o.address().toBech32() !== p.roleAddress) fail("an extra output pays an address that is not the signing role's wallet");
    if ((o.amount().multiasset()?.size ?? 0) > 0) fail("an extra output carries tokens");
  }

  const reds = arr<any>(tx.witnessSet().redeemers?.());
  if (reds.length !== 1) fail(`expected exactly 1 redeemer, found ${reds.length}`);
  if (reds[0].data().toCbor().toLowerCase() !== dataToCbor(advanceRedeemer()).toLowerCase()) fail("the redeemer is not SpendAction::Advance");

  const signers = arr<any>(body.requiredSigners()).map(hexOf);
  if (signers.length !== 1 || signers[0] !== p.rolePkh) fail("required signers must be exactly the signing role's key");
  if (BigInt(body.fee()) > ADVANCE_LIMITS.maxFeeLovelace) fail(`fee ${body.fee()} is above the ${ADVANCE_LIMITS.maxFeeLovelace} safety limit`);
  if (body.ttl() === undefined || Number(body.ttl()) !== b.ttlSlot) fail("the transaction has no TTL (or the wrong one)");
  if (!body.scriptDataHash()) fail("missing script data hash");
}
