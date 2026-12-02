// Applies the role registry to the compiled LotTracker validator and derives the
// policy id + script address. Pure: no network, no file access. Callers pass in
// the blueprint's compiledCode so this runs the same in scripts, tests and the browser.
//
// LotTracker is one multi-purpose validator, so policy id == script hash == the
// payment credential of the script address (see contracts/cardano/README.md).

import { applyParamsToScript, byteString, conStr0, list, resolveScriptHash, serializePlutusScript } from "@meshsdk/core";

export const ROLES = ["estate", "factory", "broker", "auctioneer", "exporter"] as const;
export type RoleName = (typeof ROLES)[number];

/** Payment key hashes (56 hex chars) allowed to sign each role. Field order MUST match `Registry` in types.ak. */
export type Registry = Record<RoleName, string[]>;

export const PREPROD_NETWORK_ID = 0; // testnets (Preprod and Preview) share network id 0

const HEX56 = /^[0-9a-f]{56}$/;

export function normalizeRegistry(input: Registry): Registry {
  const seen = new Map<string, RoleName>();
  const out = {} as Registry;
  for (const role of ROLES) {
    const hashes = input[role];
    if (!Array.isArray(hashes) || hashes.length === 0) throw new Error(`registry.${role} needs at least one key hash`);
    out[role] = hashes.map((h) => {
      const k = h.trim().toLowerCase();
      if (!HEX56.test(k)) throw new Error(`registry.${role}: "${h}" is not a 56-hex-character payment key hash`);
      const prev = seen.get(k);
      if (prev && prev !== role)
        throw new Error(`key hash ${k} is used for both ${prev} and ${role}; each role needs its own wallet`);
      seen.set(k, role);
      return k;
    });
  }
  return out;
}

/** Plutus Data for `Registry { estates, factories, brokers, auctioneers, exporters }`. */
export function registryData(registry: Registry) {
  const r = normalizeRegistry(registry);
  return conStr0(ROLES.map((role) => list(r[role].map((h) => byteString(h)))));
}

export type DerivedScript = {
  appliedCode: string; // CBOR hex of the parameterised script
  policyId: string; // == script hash
  scriptAddress: string; // bech32, enterprise script address
};

export function deriveScript(compiledCode: string, registry: Registry, networkId = PREPROD_NETWORK_ID): DerivedScript {
  const appliedCode = applyParamsToScript(compiledCode, [registryData(registry)], "JSON");
  const policyId = resolveScriptHash(appliedCode, "V3");
  const { address } = serializePlutusScript({ code: appliedCode, version: "V3" }, undefined, networkId);
  return { appliedCode, policyId, scriptAddress: address };
}

// ---- blueprint helpers -----------------------------------------------------

type BlueprintValidator = { title: string; hash: string; compiledCode: string };
export type Blueprint = { preamble: { plutusVersion: string; compiler: { version: string } }; validators: BlueprintValidator[] };

/** Returns the compiled code, checking mint/spend share one script (the README relies on it). */
export function lotTrackerCode(blueprint: Blueprint): string {
  const find = (suffix: string) => {
    const v = blueprint.validators.find((x) => x.title === `lot_tracker.lot_tracker.${suffix}`);
    if (!v) throw new Error(`blueprint has no lot_tracker.lot_tracker.${suffix}`);
    return v;
  };
  const mint = find("mint");
  const spend = find("spend");
  if (mint.compiledCode !== spend.compiledCode || mint.hash !== spend.hash)
    throw new Error("mint and spend are different scripts: policy id would no longer equal the script hash");
  if (blueprint.preamble.plutusVersion !== "v3") throw new Error(`expected Plutus v3, blueprint says ${blueprint.preamble.plutusVersion}`);
  return spend.compiledCode;
}
