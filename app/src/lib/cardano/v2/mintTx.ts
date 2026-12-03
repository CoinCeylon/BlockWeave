// Schema v2: builds the transaction that mints ONE lot passport NFT and locks it at the v2 LotTracker script with
// the initial Harvested datum (origin group + first digest). Same shape and same safety model as the v1 builder
// (src/lib/cardano/mintTx.ts); only the datum and its rules differ.
//
// Pure with respect to the network: every chain fact (UTxOs, cost models, protocol parameters, evaluator) is
// passed in, so the same code runs against Blockfrost in a CLI and against the real compiled v2 validator
// evaluated offline in tests.
import { MeshTxBuilder, resolveSlotNo, resolveTxHash, type IEvaluator, type Protocol, type UTxO } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { createLotRedeemer, dataToCbor } from "../codecs";
import { lotNameFromSeed } from "../lotName";
import { ADA, MINT_LIMITS, estimateLockedLovelace, isPureAda, lovelaceOf } from "../mintTx";
import type { Registry } from "../script";
import { assertDatumV2, decodeLotDatumV2, lotDatumV2Cbor, sameDatumV2 } from "./codecs";
import { mintProblems } from "./rules";
import type { LotDatumV2, OriginV2 } from "./types";

const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;

/** What the estate declares for a new lot. The digest commits the public checkpoint envelope (see the digest step). */
export type NewLotV2 = { lotId: string; origin: OriginV2; digest: string };

export type MintParamsV2 = {
  appliedCode: string;
  policyId: string;
  scriptAddress: string;
  registry: Registry;
  estateAddress: string;
  estatePkh: string;
  /** Consumed; its hash becomes the NFT name. */
  seed: UTxO;
  /** Separate pure-ADA UTxO, never spent by the transaction. */
  collateral: UTxO;
  /** Other estate UTxOs the builder may use for fee/change. Must not contain the collateral. */
  spendable: UTxO[];
  lot: NewLotV2;
  evaluator: IEvaluator;
  /** [PlutusV1, PlutusV2, PlutusV3] cost models, fetched strictly from the chain (or defaults in tests). */
  costModels: number[][];
  protocol?: Partial<Protocol>;
  nowMs?: number;
  ttlSlot?: number;
  coinsPerUtxoByte?: bigint;
};

export type BuiltMintV2 = {
  unsignedTx: string;
  txHash: string;
  lotName: string;
  assetUnit: string;
  datum: LotDatumV2;
  datumCbor: string;
  lockedLovelace: bigint;
  fee: bigint;
  ttlSlot: number;
  seed: { txHash: string; outputIndex: number };
  collateral: { txHash: string; outputIndex: number };
};

/** The v2 datum is bigger, so the seed must also cover what is locked with the NFT plus a fee and change allowance. */
export const MINT_V2_ALLOWANCE_LOVELACE = 3n * ADA;

function checkInputs(p: MintParamsV2, locked: bigint) {
  const { seed, collateral } = p;
  if (ref(seed) === ref(collateral)) throw new Error("the seed and the collateral must be different UTxOs");
  if (seed.output.address !== p.estateAddress) throw new Error(`seed ${ref(seed)} does not belong to the estate wallet`);
  if (collateral.output.address !== p.estateAddress) throw new Error(`collateral ${ref(collateral)} does not belong to the estate wallet`);
  if (!isPureAda(seed)) throw new Error(`seed ${ref(seed)} carries tokens; use a pure-ADA UTxO`);
  if (!isPureAda(collateral)) throw new Error(`collateral ${ref(collateral)} carries tokens; use a pure-ADA UTxO`);
  const need = locked + MINT_V2_ALLOWANCE_LOVELACE > MINT_LIMITS.minSeedLovelace ? locked + MINT_V2_ALLOWANCE_LOVELACE : MINT_LIMITS.minSeedLovelace;
  if (lovelaceOf(seed) < need) throw new Error(`seed ${ref(seed)} has ${lovelaceOf(seed)} lovelace; this lot locks ${locked} with its NFT, so the seed needs at least ${need}`);
  const c = lovelaceOf(collateral);
  if (c < MINT_LIMITS.minCollateralLovelace) throw new Error(`collateral ${ref(collateral)} has ${c} lovelace; need at least ${MINT_LIMITS.minCollateralLovelace}`);
  if (c > MINT_LIMITS.maxCollateralLovelace)
    throw new Error(`collateral ${ref(collateral)} has ${c} lovelace; keep it at most ${MINT_LIMITS.maxCollateralLovelace} (it is forfeited if a script fails). Run cardano:prepare.`);
  for (const u of p.spendable) {
    if (ref(u) === ref(collateral)) throw new Error("spendable UTxOs must not include the collateral");
    if (u.output.address !== p.estateAddress) throw new Error(`spendable ${ref(u)} is not at the estate address`);
  }
  if (!/^[0-9a-f]{56}$/.test(p.estatePkh)) throw new Error("estatePkh must be 56 lowercase hex characters");
}

/** The datum a new lot starts with (not yet checked against the rules). */
export function newLotDatum(p: Pick<MintParamsV2, "estatePkh" | "lot">, lotName: string): LotDatumV2 {
  return {
    schemaVersion: 2,
    lotName,
    lotId: p.lot.lotId,
    estate: p.estatePkh,
    stage: "Harvested",
    holder: p.estatePkh,
    origin: p.lot.origin,
    processing: null,
    brokerage: null,
    sale: null,
    export: null,
    checkpointDigests: [p.lot.digest],
  };
}

export async function buildMintTxV2(p: MintParamsV2): Promise<BuiltMintV2> {
  const seedRef = { txHash: p.seed.input.txHash, outputIndex: p.seed.input.outputIndex };
  const lotName = lotNameFromSeed(seedRef);
  const datum = newLotDatum(p, lotName);
  const problems = [...mintProblems(p.registry, datum, lotName, [p.estatePkh])];
  if (problems.length) throw new Error(`refusing to build: ${problems.join("; ")}`);
  assertDatumV2(datum); // the spec's stricter per-datum checks (NFC, control characters, ISO country)

  const datumCbor = lotDatumV2Cbor(datum);
  const lockedLovelace = estimateLockedLovelace(datumCbor, p.coinsPerUtxoByte);
  checkInputs(p, lockedLovelace);

  const redeemerCbor = dataToCbor(createLotRedeemer(seedRef));
  const assetUnit = p.policyId + lotName;
  const now = p.nowMs ?? Date.now();
  const ttlSlot = p.ttlSlot ?? Number(resolveSlotNo("preprod", now + MINT_LIMITS.ttlSeconds * 1000));

  const builder = new MeshTxBuilder({ evaluator: p.evaluator });
  builder.setCostModels(p.costModels);
  if (p.protocol) builder.protocolParams(p.protocol);

  builder
    .txIn(p.seed.input.txHash, p.seed.input.outputIndex, p.seed.output.amount, p.seed.output.address, 0)
    .mintPlutusScriptV3()
    .mint("1", p.policyId, lotName)
    .mintingScript(p.appliedCode)
    .mintRedeemerValue(redeemerCbor, "CBOR")
    .txOut(p.scriptAddress, [
      { unit: assetUnit, quantity: "1" },
      { unit: "lovelace", quantity: lockedLovelace.toString() },
    ])
    .txOutInlineDatumValue(datumCbor, "CBOR")
    .requiredSignerHash(p.estatePkh)
    .txInCollateral(p.collateral.input.txHash, p.collateral.input.outputIndex, p.collateral.output.amount, p.collateral.output.address)
    .invalidHereafter(ttlSlot)
    .changeAddress(p.estateAddress)
    .selectUtxosFrom(p.spendable.filter((u) => ref(u) !== ref(p.seed)));

  const unsignedTx = await builder.complete();
  const txHash = resolveTxHash(unsignedTx);

  const built: BuiltMintV2 = {
    unsignedTx, txHash, lotName, assetUnit, datum, datumCbor, lockedLovelace,
    fee: BigInt(builder.meshTxBuilderBody.fee ?? "0"),
    ttlSlot, seed: seedRef,
    collateral: { txHash: p.collateral.input.txHash, outputIndex: p.collateral.input.outputIndex },
  };
  assertMintTxSafeV2(built, p);
  return built;
}

// cardano-sdk Hash objects expose their hex through toCore(); plain strings pass through.
const hexOf = (h: any): string => String(typeof h === "string" ? h : typeof h?.toCore === "function" ? h.toCore() : h.value?.()).toLowerCase();
const arr = <T>(x: any): T[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values ? x.values() : x));

/**
 * Defence in depth: re-reads the SERIALISED transaction (not the builder's own bookkeeping) and refuses anything
 * that is not exactly the intended mint, including a datum that does not decode back to the intended v2 datum.
 */
export function assertMintTxSafeV2(b: BuiltMintV2, p: Pick<MintParamsV2, "policyId" | "scriptAddress" | "estateAddress" | "estatePkh" | "spendable" | "seed" | "registry">): void {
  const tx: any = deserializeTx(b.unsignedTx);
  const body: any = tx.body();
  const fail = (why: string): never => {
    throw new Error(`refusing to use the built transaction: ${why}`);
  };

  const offered = new Set([ref(p.seed), ...p.spendable.map(ref)]);
  const inputs = arr<any>(body.inputs()).map((i) => `${i.transactionId()}#${i.index()}`);
  if (!inputs.includes(ref(p.seed))) fail("the seed is not spent");
  for (const i of inputs) if (!offered.has(i)) fail(`unexpected input ${i}`);
  if (inputs.includes(`${b.collateral.txHash}#${b.collateral.outputIndex}`)) fail("the collateral UTxO is also an input");

  const mint = body.mint();
  const entries: Array<[string, bigint]> = mint ? Array.from((mint as Map<string, bigint>).entries()) : [];
  if (entries.length !== 1) fail(`expected exactly 1 mint entry, found ${entries.length}`);
  const [unit, qty] = entries[0];
  if (unit !== b.assetUnit) fail(`minted asset ${unit} is not ${b.assetUnit}`);
  if (qty !== 1n) fail(`minted quantity is ${qty}, not 1`);

  const outs = arr<any>(body.outputs());
  const nftOuts = outs.filter((o) => {
    const ma = o.amount().multiasset();
    return ma && ma.size > 0;
  });
  if (nftOuts.length !== 1) fail(`expected 1 output holding the NFT, found ${nftOuts.length}`);
  const nft = nftOuts[0];
  if (nft.address().toBech32() !== p.scriptAddress) fail("the NFT output is not at the LotTracker script address");
  const ma: Map<string, bigint> = nft.amount().multiasset();
  if (ma.size !== 1 || ma.get(b.assetUnit) !== 1n) fail("the script output must hold exactly the one lot NFT");
  const d = nft.datum();
  const inline = d && d.kind && d.asInlineData ? d.asInlineData() : undefined;
  if (!inline) fail("the script output has no inline datum");
  const cbor = inline.toCbor().toLowerCase();
  if (cbor !== b.datumCbor.toLowerCase()) fail("the on-chain datum differs from the intended datum");
  const onChain = decodeLotDatumV2(cbor);
  if (!sameDatumV2(onChain, b.datum)) fail("the serialised datum does not decode to the intended datum");
  const problems = mintProblems(p.registry, onChain, b.lotName, [p.estatePkh]);
  if (problems.length) fail(problems.join("; "));
  if (BigInt(nft.amount().coin()) !== b.lockedLovelace) fail("unexpected ADA locked with the NFT");
  for (const o of outs) {
    if (o === nft) continue;
    if (o.address().toBech32() !== p.estateAddress) fail("an extra output pays an address that is not the estate wallet");
  }

  const signers = arr<any>(body.requiredSigners()).map(hexOf);
  if (signers.length !== 1 || signers[0] !== p.estatePkh) fail("required signers must be exactly the estate key");
  const col = arr<any>(body.collateral()).map((i) => `${i.transactionId()}#${i.index()}`);
  if (col.length !== 1 || col[0] !== `${b.collateral.txHash}#${b.collateral.outputIndex}`) fail("collateral is not the prepared collateral UTxO");
  if (BigInt(body.fee()) > MINT_LIMITS.maxFeeLovelace) fail(`fee ${body.fee()} is above the ${MINT_LIMITS.maxFeeLovelace} safety limit`);
  if (body.ttl() === undefined || Number(body.ttl()) !== b.ttlSlot) fail("the transaction has no TTL (or the wrong one)");
  if (!body.scriptDataHash()) fail("missing script data hash");
}
