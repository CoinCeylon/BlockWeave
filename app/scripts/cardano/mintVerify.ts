// On-chain verification of a minted lot passport. Reads only (strict Blockfrost client).
// Every check is independent and reported; a lot is "verified" only if ALL pass.
import { decodeLotDatum, sameDatum, type LotDatumFields } from "../../src/lib/cardano/codecs";
import { lotNameFromSeed } from "../../src/lib/cardano/lotName";
import type { StrictBlockfrost } from "./blockfrost";

export type LotReader = Pick<StrictBlockfrost, "assetInfo" | "assetTransactions" | "addressUtxosWithAsset" | "txUtxos" | "txDetail">;

export type VerifyContext = { policyId: string; scriptAddress: string; estatePkh: string };

export type Check = { name: string; ok: boolean; detail: string };
export type VerifyReport = {
  ok: boolean;
  unit: string;
  txHash: string | null;
  datum: LotDatumFields | null;
  checks: Check[];
};

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * @param lotName 64-hex asset name
 * @param expect  optional extra expectations (known after a mint run, absent for `verify-lot`)
 */
export async function verifyLot(
  reader: LotReader,
  ctx: VerifyContext,
  lotName: string,
  expect: { txHash?: string; datum?: LotDatumFields; seed?: { txHash: string; outputIndex: number } } = {},
): Promise<VerifyReport> {
  if (!HEX64.test(lotName)) throw new Error("lot name must be 64 lowercase hex characters");
  const unit = ctx.policyId + lotName;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  let txHash: string | null = null;
  let datum: LotDatumFields | null = null;

  // 1. the asset: exists, one unit, one mint, under our policy
  const asset = await reader.assetInfo(unit);
  if (!asset) {
    add("asset exists on chain", false, `no asset ${unit} (policy ${ctx.policyId})`);
    return { ok: false, unit, txHash, datum, checks };
  }
  add("asset exists on chain", true, unit);
  add("policy id matches the deployment", asset.policyId === ctx.policyId, asset.policyId);
  add("total supply is exactly 1", asset.quantity === 1n, `quantity ${asset.quantity}`);
  add("minted once and never burned", asset.mintOrBurnCount === 1, `mint_or_burn_count ${asset.mintOrBurnCount}`);
  txHash = asset.initialMintTxHash;
  if (expect.txHash) add("minted by the expected transaction", txHash === expect.txHash, txHash);

  // 2. where the NFT is now: exactly one UTxO, at the LotTracker script, with a valid inline datum
  const holders = await reader.addressUtxosWithAsset(ctx.scriptAddress, unit);
  add("NFT is locked at the LotTracker script address", holders.length === 1, `${holders.length} UTxO(s) at ${ctx.scriptAddress} hold it`);
  if (holders.length === 1) {
    const h = holders[0];
    const qty = h.output.amount.find((a) => a.unit === unit)?.quantity;
    add("that UTxO holds exactly one NFT", qty === "1", `quantity ${qty}`);
    if (!h.output.plutusData) add("inline datum present", false, "the script output has no inline datum");
    else {
      try {
        datum = decodeLotDatum(h.output.plutusData);
        add("inline datum decodes as a LotDatum", true, `stage ${datum.stage}, ${datum.weightKg} kg, ${datum.region}/${datum.grade}`);
      } catch (e) {
        add("inline datum decodes as a LotDatum", false, (e as Error).message);
      }
    }
  }

  // 3. datum content agrees with the NFT and the registry
  if (datum) {
    add("datum lot_name equals the NFT asset name", datum.lotName === lotName, datum.lotName);
    add("datum estate is the registered estate key", datum.estate === ctx.estatePkh, datum.estate);
    // (the CURRENT datum may be at a later stage after checkpoints; the mint-time datum is checked in step 4)
  }

  // 4. the minting transaction: spent the seed the name was derived from, paid the script
  const tx = txHash ? await reader.txUtxos(txHash) : null;
  if (!tx) add("minting transaction is readable", false, `no UTxO data for ${txHash}`);
  else {
    const derived = tx.inputs.find((i) => !i.collateral && lotNameFromSeed({ txHash: i.txHash, outputIndex: i.outputIndex }) === lotName);
    add("NFT name = hash of an input this transaction spent (uniqueness proof)", !!derived, derived ? `${derived.txHash}#${derived.outputIndex}` : "no input hashes to this name");
    if (expect.seed) add("spent the expected seed", !!derived && derived.txHash === expect.seed.txHash && derived.outputIndex === expect.seed.outputIndex, `${expect.seed.txHash}#${expect.seed.outputIndex}`);
    const out = tx.outputs.find((o) => !o.collateral && o.amount.some((a) => a.unit === unit));
    add("transaction output with the NFT is at the script address", !!out && out.address === ctx.scriptAddress, out ? out.address : "no output carries the NFT");
    let mintDatum: LotDatumFields | null = null;
    if (out?.inlineDatum) {
      try { mintDatum = decodeLotDatum(out.inlineDatum); } catch { /* reported below */ }
    }
    add(
      "mint-time datum is a valid initial state (Harvested, held by the estate, no sale)",
      !!mintDatum && mintDatum.stage === "Harvested" && mintDatum.holder === mintDatum.estate && mintDatum.sale === null && mintDatum.lotName === lotName && mintDatum.estate === ctx.estatePkh,
      mintDatum ? `stage ${mintDatum.stage}` : "missing or undecodable inline datum",
    );
    if (expect.datum) add("mint-time datum equals the datum we submitted", !!mintDatum && sameDatum(mintDatum, expect.datum), "field-by-field comparison");
    if (mintDatum && datum) {
      const fixed = (d: LotDatumFields) => JSON.stringify([d.lotName, d.estate, d.region, d.grade, d.weightKg, d.harvestDate]);
      add("origin fields are unchanged since the mint", fixed(mintDatum) === fixed(datum), "lot_name, estate, region, grade, weight, harvest date");
    }
    const detail = txHash ? await reader.txDetail(txHash) : null;
    add("transaction is in a block and its scripts validated", !!detail && detail.validContract, detail ? `block ${detail.block} (height ${detail.blockHeight})` : "not found");
  }

  // 5. history: the asset's first transaction is the mint
  const hist = await reader.assetTransactions(unit);
  add("asset history starts with the minting transaction", hist.length >= 1 && hist[0].txHash === txHash, hist.length ? `${hist.length} transaction(s); first ${hist[0].txHash}` : "no transactions");

  return { ok: checks.every((c) => c.ok), unit, txHash, datum, checks };
}
