// v2 step 2: how big is the proposed datum at each stage? Offline, no network, no keys.
//
//   npm run cardano:bench-v2
//
// Builds the spec's on-chain core (section 6 of TeaTrail-Full-Schema.md) as REAL Plutus Data, serialises it to
// CBOR exactly as an inline datum would be, and reports bytes and the minimum ADA the NFT output must hold.
// Two profiles: "typical" (the spec's demo example values) and "worst case" (every text field at the 96-byte
// cap and every number at its cap). Transaction size and script execution cost need the compiled v2 validator
// and are NOT measured here.
import { byteString, conStr, integer, list } from "@meshsdk/core";
import { dataToCbor, lotDatumCbor, utf8Hex } from "../../src/lib/cardano/codecs";

const COINS_PER_BYTE = 4310n; // Preprod coinsPerUtxoByte (what the app reads from Blockfrost)
const TX_LIMIT = 16384; // Preprod maxTxSize in bytes
const ID_CAP = 96; // spec: identifiers / reference strings at most 96 UTF-8 bytes
const NUM_CAP = 10n ** 15n; // spec: weights and money capped at 10^15 integer units

type Profile = { text: (typical: string) => string; num: (typical: number) => bigint };
const typical: Profile = { text: (s) => s, num: (n) => BigInt(n) };
const worst: Profile = { text: () => "x".repeat(ID_CAP), num: () => NUM_CAP };

const T = (p: Profile, s: string) => byteString(utf8Hex(p.text(s)));
const N = (p: Profile, n: number) => integer(Number(p.num(n) > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : p.num(n)));
const H = (fill: string) => byteString(fill.repeat(32).slice(0, 64)); // a 32-byte hash
const some = (x: any) => conStr(0, [x]);
const none = () => conStr(1, []);

const origin = (p: Profile) =>
  conStr(0, [T(p, "EST-DEMO-001"), T(p, "Highland Estate (Demo)"), T(p, "TLRS-DEMO-001"), T(p, "Nuwara Eliya"), T(p, "HB-2026-001"), N(p, 20417), N(p, 500000), T(p, "FAC-DEMO-001")]);
const processing = (p: Profile) =>
  conStr(0, [T(p, "FAC-DEMO-001"), T(p, "MF-DEMO-001"), N(p, 20417), N(p, 500000), N(p, 0), T(p, "MB-2026-001"), N(p, 20418), T(p, "Black tea"), T(p, "Orthodox"), T(p, "BOP"), N(p, 110000), T(p, "INV-2026-001"), T(p, "HIGHLAND DEMO"), N(p, 10), N(p, 110000)]);
const brokerage = (p: Profile) =>
  conStr(0, [T(p, "BRO-DEMO-001"), T(p, "BR-DEMO-001"), T(p, "DTB"), N(p, 20420), N(p, 110000), N(p, 10), N(p, 0), T(p, "SALE-DEMO-001"), T(p, "LOT-0251"), N(p, 110000), N(p, 20422)]);
const sale = (p: Profile) =>
  conStr(0, [T(p, "AUC-DEMO-001"), T(p, "ATTEMPT-DEMO-001"), conStr(1, []), none(), none(), T(p, "EXP-DEMO-001"), N(p, 125000), N(p, 110000), N(p, 13750000), N(p, 1796032800000), T(p, "SC-001")]);
const exp = (p: Profile) =>
  conStr(0, [T(p, "EXP-DEMO-001"), T(p, "EXP-DEMO-001"), N(p, 20424), N(p, 110000), T(p, "FP-001"), conStr(0, []), T(p, "DE"), N(p, 110000), N(p, 20427), H("a1"), H("b2"), H("c3")]);

const STAGES = ["Harvested", "Processed", "Brokered", "Sold", "Exported"] as const;

function datum(p: Profile, stage: number) {
  const digests = Array.from({ length: stage + 1 }, (_, i) => H(String(i + 1).padStart(2, "0")));
  return conStr(0, [
    integer(2), // schemaVersion
    byteString("ab".repeat(32)), // lotName
    T(p, "LOT-2026-0001"), // lotId
    byteString("cd".repeat(28)), // estate key hash
    conStr(stage, []), // stage
    byteString("ef".repeat(28)), // holder key hash
    origin(p), // the spec makes origin non-null
    stage >= 1 ? some(processing(p)) : none(),
    stage >= 2 ? some(brokerage(p)) : none(),
    stage >= 3 ? some(sale(p)) : none(),
    stage >= 4 ? some(exp(p)) : none(),
    list(digests),
  ]);
}

/** Same formula as mintTx.estimateLockedLovelace's core: (160 + output overhead + datum) * coinsPerUtxoByte. */
function minLovelace(datumBytes: number): bigint {
  const size = 160n + 29n + 72n + BigInt(datumBytes) + 30n; // address + asset bytes + overhead, as in the app
  return (size * COINS_PER_BYTE * 125n) / 100n; // the app's 25% headroom
}
const ada = (l: bigint) => (Number(l) / 1e6).toFixed(2);

function run(label: string, p: Profile) {
  console.log(`\n${label}`);
  console.log("stage       datum bytes   min ADA locked   vs tx limit (16 KiB)");
  for (let s = 0; s < 5; s++) {
    const bytes = dataToCbor(datum(p, s)).length / 2;
    console.log(`${STAGES[s].padEnd(11)} ${String(bytes).padStart(11)}   ${ada(minLovelace(bytes)).padStart(14)}   ${((bytes / TX_LIMIT) * 100).toFixed(1).padStart(6)}% of one tx`);
  }
}

const v1 = lotDatumCbor({ lotName: "ab".repeat(32), estate: "cd".repeat(28), region: "Nuwara Eliya", grade: "BOPF", weightKg: 1200, harvestDate: 1796169600000, stage: "Harvested", holder: "cd".repeat(28), note: "First flush", sale: null });
console.log(`v1 datum today (Harvested): ${v1.length / 2} bytes, min ADA about ${ada(minLovelace(v1.length / 2))}`);
run("v2 TYPICAL (the spec's demo values)", typical);
run("v2 WORST CASE (every text field 96 bytes, every number at its 10^15 cap)", worst);
console.log("\nNot measured here: transaction size, script execution memory/steps and fees. Those need the compiled v2 validator.");
