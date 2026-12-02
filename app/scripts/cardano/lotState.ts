// Reads a lot's CURRENT state from the chain, from the lot name alone (strict client).
// The lot is "where the NFT is": exactly one UTxO at the LotTracker script address holds it, and its
// inline datum is the state. Anything else (none, several, no datum, a datum that does not decode or
// does not belong to the NFT) throws a specific error rather than guessing.
import type { UTxO } from "@meshsdk/core";
import { readLotUtxo } from "../../src/lib/cardano/advanceTx";
import type { LotDatumFields } from "../../src/lib/cardano/codecs";
import type { StrictBlockfrost } from "./blockfrost";

export type LotStateReader = Pick<StrictBlockfrost, "addressUtxosWithAsset">;
export type LotState = { utxo: UTxO; datum: LotDatumFields; assetUnit: string };

const HEX64 = /^[0-9a-f]{64}$/;

export async function readLotState(reader: LotStateReader, ctx: { policyId: string; scriptAddress: string }, lotName: string): Promise<LotState> {
  if (!HEX64.test(lotName)) throw new Error("lot name must be 64 lowercase hex characters");
  const unit = ctx.policyId + lotName;
  const holders = await reader.addressUtxosWithAsset(ctx.scriptAddress, unit);
  if (holders.length === 0) throw new Error(`no UTxO at the LotTracker script address holds ${unit}. Wrong lot name or policy, or the lot is not on this deployment.`);
  if (holders.length > 1) throw new Error(`${holders.length} UTxOs at the script address hold ${unit}; a lot must be held by exactly one. Refusing to continue.`);
  const utxo = holders[0];
  const { datum, assetUnit } = readLotUtxo(utxo, ctx.policyId, ctx.scriptAddress);
  if (datum.lotName !== lotName) throw new Error("the datum's lot_name does not equal the lot name you asked for");
  return { utxo, datum, assetUnit };
}
