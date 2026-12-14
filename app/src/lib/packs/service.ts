// The rules of pack registration, with no HTTP in it: injectable store, lot source and clock, so every rule is testable.
//
//   * A pack can be registered only when its lot is confirmed Exported. The check runs here, on the server, on every
//     status request and every claim; the browser is never trusted for it.
//   * Looking at a pack (status) never changes anything. Only claim() writes.
//   * The first successful claim binds the pack to the claiming browser (its device token's hash). The same browser
//     later sees "registered here"; any other browser sees "registered elsewhere" with the date.
//   * Nothing here says or implies the tea is guaranteed genuine; it reports only what the records show.
import { hashDeviceToken, hashPackCode, isDeviceToken, newDeviceToken, normalizePackCode } from "./codes";
import type { PackRecord, PackStore } from "./store";

export type LotCheck = { exported: true } | { exported: false; reason: string };

/** Answers "is the lot behind this pack confirmed Exported?". Throws if it cannot tell (the caller then refuses). */
export interface LotSource {
  check(pack: PackRecord): Promise<LotCheck>;
}

export type PackView = {
  state: "claimable" | "claimed_now" | "registered_here" | "registered_elsewhere" | "not_ready";
  lotName: string;
  /** "mock" packs belong to demo data and must be labelled as specimens in every screen */
  specimen: boolean;
  /** when the pack was registered (registered_* and claimed_now) */
  claimedAt?: number;
  /** why the pack cannot be registered yet (not_ready) */
  reason?: string;
};

export type PackResult =
  | { ok: true; view: PackView; /** set only when a NEW device token was issued and must be stored in the cookie */ issuedToken?: string }
  | { ok: false; error: "invalid_code" | "unknown_pack" };

export type PackDeps = { store: PackStore; lots: LotSource; now: () => number };

type Loaded = { error: "invalid_code" | "unknown_pack"; rec?: undefined } | { error?: undefined; rec: NonNullable<Awaited<ReturnType<PackStore["get"]>>> };

async function load(deps: PackDeps, rawCode: unknown): Promise<Loaded> {
  const code = normalizePackCode(rawCode);
  if (!code) return { error: "invalid_code" };
  const rec = await deps.store.get(hashPackCode(code));
  if (!rec) return { error: "unknown_pack" };
  return { rec };
}

const base = (pack: PackRecord) => ({ lotName: pack.lotName, specimen: pack.source === "mock" });

/** Read only. `deviceToken` is the token from the browser's cookie, if any. */
export async function packStatus(deps: PackDeps, rawCode: unknown, deviceToken: string | null): Promise<PackResult> {
  const l = await load(deps, rawCode);
  if (!l.rec) return { ok: false, error: l.error };
  const { pack, claim } = l.rec;
  const lot = await deps.lots.check(pack);
  if (!lot.exported) return { ok: true, view: { state: "not_ready", ...base(pack), reason: lot.reason } };
  if (!claim) return { ok: true, view: { state: "claimable", ...base(pack) } };
  const here = isDeviceToken(deviceToken) && hashDeviceToken(deviceToken) === claim.deviceHash;
  return { ok: true, view: { state: here ? "registered_here" : "registered_elsewhere", ...base(pack), claimedAt: claim.claimedAt } };
}

/** The only function that writes. Call it only from an explicit user action (a POST). */
export async function claimPack(deps: PackDeps, rawCode: unknown, deviceToken: string | null): Promise<PackResult> {
  const l = await load(deps, rawCode);
  if (!l.rec) return { ok: false, error: l.error };
  const { pack } = l.rec;
  const lot = await deps.lots.check(pack); // may throw: then nothing is claimed
  if (!lot.exported) return { ok: true, view: { state: "not_ready", ...base(pack), reason: lot.reason } };

  // reuse this browser's token if it sent a valid one, otherwise mint a new one
  const reuse = isDeviceToken(deviceToken);
  const token = reuse ? deviceToken : newDeviceToken();
  const deviceHash = hashDeviceToken(token);
  const { won, claim } = await deps.store.claim(l.rec.pack.packHash, deviceHash, deps.now());
  if (won) return { ok: true, view: { state: "claimed_now", ...base(pack), claimedAt: claim.claimedAt }, issuedToken: reuse ? undefined : token };
  const here = claim.deviceHash === deviceHash && reuse;
  return { ok: true, view: { state: here ? "registered_here" : "registered_elsewhere", ...base(pack), claimedAt: claim.claimedAt } };
}
