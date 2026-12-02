// NFT asset name for a lot = blake2b_256(cbor(seed OutputReference)).
// Mirrors `lot_name_from_seed` in contracts/cardano/validators/lot_tracker.ak.
// The Aiken test `lot_name_matches_offchain_fixture` pins the same value, so a
// change to either side's encoding fails `aiken check` (and tests/cardano).

import { mConStr0, resolveDataHash } from "@meshsdk/core";

export type OutRef = { txHash: string; outputIndex: number };

const HEX64 = /^[0-9a-fA-F]{64}$/;

/** Returns the 32-byte asset name as lowercase hex. */
export function lotNameFromSeed(seed: OutRef): string {
  if (!HEX64.test(seed.txHash)) throw new Error("seed txHash must be 64 hex characters");
  if (!Number.isInteger(seed.outputIndex) || seed.outputIndex < 0)
    throw new Error("seed outputIndex must be a non-negative integer");
  // OutputReference = Constr 0 [tx_id: bytes, output_index: int] (Plutus V3 context)
  return resolveDataHash(mConStr0([seed.txHash.toLowerCase(), seed.outputIndex]), "Mesh");
}
