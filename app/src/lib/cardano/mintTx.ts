// D3: builds the transaction that mints ONE lot passport NFT and locks it at the LotTracker
// script address with the initial Harvested datum.
//
// Pure with respect to the network: every chain fact (UTxOs, cost models, protocol params,
// evaluator) is passed in, so the same code runs against Blockfrost in the CLI and against an
// offline evaluator + the real compiled validator in tests.

import { MeshTxBuilder, resolveSlotNo, resolveTxHash, type IEvaluator, type Protocol, type UTxO } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { createLotRedeemer, dataToCbor, lotDatumCbor, validateNewLot, type LotDatumFields } from "./codecs";
import { lotNameFromSeed } from "./lotName";
import type { NewLotInput } from "../data";

export const ADA = 1_000_000n;

export const MINT_LIMITS = {
  /** the seed must comfortably fund the locked ADA, the fee and a change output */
  minSeedLovelace: 10n * ADA,
  minCollateralLovelace: 5n * ADA,
  /** collateral is forfeited if the script fails, so never expose a big UTxO */
  maxCollateralLovelace: 10n * ADA,
  minLockedLovelace: 3n * ADA,
  maxFeeLovelace: 1n * ADA,
  ttlSeconds: 2 * 60 * 60,
} as const;

/** Conservative Babbage min-ADA for the script output (coins-per-byte * (160 + serialised size)). */
export function estimateLockedLovelace(datumCborHex: string, coinsPerUtxoByte = 4310n): bigint {
  const datumBytes = BigInt(datumCborHex.length / 2);
  const addressBytes = 29n; // enterprise script address
  const assetBytes = 28n + 32n + 12n; // policy + name + map overhead
  const overhead = 30n;
  const size = 160n + addressBytes + assetBytes + datumBytes + overhead;
  const raw = (size * coinsPerUtxoByte * 125n) / 100n; // 25% headroom
  const rounded = ((raw + 99_999n) / 100_000n) * 100_000n;
  return rounded > MINT_LIMITS.minLockedLovelace ? rounded : MINT_LIMITS.minLockedLovelace;
}

export const lovelaceOf = (u: UTxO): bigint => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
export const isPureAda = (u: UTxO): boolean => u.output.amount.length === 1 && u.output.amount[0].unit === "lovelace";
const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;

export type MintParams = {
  appliedCode: string;
  policyId: string;
  scriptAddress: string;
  estateAddress: string;
  estatePkh: string;
  /** Consumed; its hash becomes the NFT name. */
  seed: UTxO;
  /** Separate pure-ADA UTxO, never spent by the transaction. */
  collateral: UTxO;
  /** Other estate UTxOs the builder may use for fee/change. Must not contain the collateral. */
  spendable: UTxO[];
  lot: NewLotInput;
  evaluator: IEvaluator;
  /** [PlutusV1, PlutusV2, PlutusV3] cost models, fetched strictly from the chain (or defaults in tests). */
  costModels: number[][];
  protocol?: Partial<Protocol>;
  /** Wall clock, only used for the TTL. */
  nowMs?: number;
  /** Absolute TTL slot; overrides nowMs + ttlSeconds. */
  ttlSlot?: number;
  coinsPerUtxoByte?: bigint;
};

export type BuiltMint = {
  unsignedTx: string;
  txHash: string;
  lotName: string;
  assetUnit: string;
  datum: LotDatumFields;
  datumCbor: string;
  lockedLovelace: bigint;
  fee: bigint;
  ttlSlot: number;
  seed: { txHash: string; outputIndex: number };
  collateral: { txHash: string; outputIndex: number };
};

function checkInputs(p: MintParams) {
  const { seed, collateral } = p;
  if (ref(seed) === ref(collateral)) throw new Error("the seed and the collateral must be different UTxOs");
  if (seed.output.address !== p.estateAddress) throw new Error(`seed ${ref(seed)} does not belong to the estate wallet`);
  if (collateral.output.address !== p.estateAddress) throw new Error(`collateral ${ref(collateral)} does not belong to the estate wallet`);
  if (!isPureAda(seed)) throw new Error(`seed ${ref(seed)} carries tokens; use a pure-ADA UTxO`);
  if (!isPureAda(collateral)) throw new Error(`collateral ${ref(collateral)} carries tokens; use a pure-ADA UTxO`);
  if (lovelaceOf(seed) < MINT_LIMITS.minSeedLovelace)
    throw new Error(`seed ${ref(seed)} has ${lovelaceOf(seed)} lovelace; need at least ${MINT_LIMITS.minSeedLovelace}`);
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

export async function buildMintTx(p: MintParams): Promise<BuiltMint> {
  checkInputs(p);

  const seedRef = { txHash: p.seed.input.txHash, outputIndex: p.seed.input.outputIndex };
  const lotName = lotNameFromSeed(seedRef);
  const datum: LotDatumFields = {
    lotName,
    estate: p.estatePkh,
    region: p.lot.region,
    grade: p.lot.grade,
    weightKg: p.lot.weightKg,
    harvestDate: p.lot.harvestDate,
    stage: "Harvested",
    holder: p.estatePkh,
    note: p.lot.note,
    sale: null,
  };
  validateNewLot(datum);
  const datumCbor = lotDatumCbor(datum);
  const redeemerCbor = dataToCbor(createLotRedeemer(seedRef));
  const lockedLovelace = estimateLockedLovelace(datumCbor, p.coinsPerUtxoByte);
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

  const built: BuiltMint = {
    unsignedTx,
    txHash,
    lotName,
    assetUnit,
    datum,
    datumCbor,
    lockedLovelace,
    fee: BigInt(builder.meshTxBuilderBody.fee ?? "0"),
    ttlSlot,
    seed: seedRef,
    collateral: { txHash: p.collateral.input.txHash, outputIndex: p.collateral.input.outputIndex },
  };
  assertMintTxSafe(built, p);
  return built;
}

// cardano-sdk Hash objects expose their hex through toCore(); plain strings pass through.
const hexOf = (h: any): string => String(typeof h === "string" ? h : typeof h?.toCore === "function" ? h.toCore() : h.value?.()).toLowerCase();
const arr = <T>(x: any): T[] => (x == null ? [] : Array.isArray(x) ? x : Array.from(x.values ? x.values() : x));

/**
 * Defence in depth: re-reads the *serialised* transaction (not the builder's own bookkeeping)
 * and refuses anything that is not exactly the intended mint. Throws with a specific reason.
 */
export function assertMintTxSafe(b: BuiltMint, p: Pick<MintParams, "policyId" | "scriptAddress" | "estateAddress" | "estatePkh" | "spendable" | "seed">): void {
  const body: any = deserializeTx(b.unsignedTx).body();
  const fail = (why: string): never => {
    throw new Error(`refusing to use the built transaction: ${why}`);
  };

  // inputs: the seed, plus only UTxOs we offered
  const offered = new Set([ref(p.seed), ...p.spendable.map(ref)]);
  const inputs = arr<any>(body.inputs()).map((i) => `${i.transactionId()}#${i.index()}`);
  if (!inputs.includes(ref(p.seed))) fail("the seed is not spent");
  for (const i of inputs) if (!offered.has(i)) fail(`unexpected input ${i}`);
  if (inputs.includes(`${b.collateral.txHash}#${b.collateral.outputIndex}`)) fail("the collateral UTxO is also an input");

  // mint: exactly one asset, quantity 1, our policy + derived name
  const mint = body.mint();
  const entries: Array<[string, bigint]> = mint ? Array.from((mint as Map<string, bigint>).entries()) : [];
  if (entries.length !== 1) fail(`expected exactly 1 mint entry, found ${entries.length}`);
  const [unit, qty] = entries[0];
  if (unit !== b.assetUnit) fail(`minted asset ${unit} is not ${b.assetUnit}`);
  if (qty !== 1n) fail(`minted quantity is ${qty}, not 1`);

  // outputs: exactly one NFT-bearing output at the script with the intended inline datum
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
  if (inline.toCbor().toLowerCase() !== b.datumCbor.toLowerCase()) fail("the on-chain datum differs from the intended datum");
  if (BigInt(nft.amount().coin()) !== b.lockedLovelace) fail("unexpected ADA locked with the NFT");
  for (const o of outs) {
    if (o === nft) continue;
    if (o.address().toBech32() !== p.estateAddress) fail("an extra output pays an address that is not the estate wallet");
  }

  // signers, collateral, fee, ttl, script data
  const signers = arr<any>(body.requiredSigners()).map(hexOf);
  if (signers.length !== 1 || signers[0] !== p.estatePkh) fail("required signers must be exactly the estate key");
  const col = arr<any>(body.collateral()).map((i) => `${i.transactionId()}#${i.index()}`);
  if (col.length !== 1 || col[0] !== `${b.collateral.txHash}#${b.collateral.outputIndex}`) fail("collateral is not the prepared collateral UTxO");
  if (BigInt(body.fee()) > MINT_LIMITS.maxFeeLovelace) fail(`fee ${body.fee()} is above the ${MINT_LIMITS.maxFeeLovelace} safety limit`);
  if (body.ttl() === undefined || Number(body.ttl()) !== b.ttlSlot) fail("the transaction has no TTL (or the wrong one)");
  if (!body.scriptDataHash()) fail("missing script data hash");
}
