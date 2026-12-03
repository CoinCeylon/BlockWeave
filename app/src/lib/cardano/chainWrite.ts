// Browser-side write flow for chain mode: ask the server to build, ask the wallet to sign, ask the server to
// submit, then wait for the block and for the lot to show the new state. Every side effect is injected, so the
// whole flow (including declined signatures, expiry and slow blocks) runs against fakes in tests.
//
// Safety: nothing here holds a key. The wallet signs; the server only submits what it prepared itself.
import type { LotWithHistory, Party, Sale, Stage } from "../types";
import type { NewLotInput } from "../data";
import type { PreparedTx, TxStatus } from "./chainTx";
import type { PendingTx, TxProgressState } from "../txProgress";
import type { SaleSource } from "./saleHandoff";

export type WriteDeps = {
  /** the address the wallet uses right now (hex, CIP-30) */
  addressHex(): Promise<string>;
  /** the wallet's witness set (hex) for an unsigned transaction */
  sign(unsignedTx: string): Promise<string>;
  /** POST/GET JSON; must throw an Error carrying the server's message on a non-2xx answer */
  post<T>(url: string, body: unknown): Promise<T>;
  get<T>(url: string): Promise<T>;
  getLot(lotName: string): Promise<LotWithHistory | null>;
  progress(p: TxProgressState): void;
  savePending(p: PendingTx | null): void;
  sleep(ms: number): Promise<void>;
  pollMs?: number;
  /** how long to wait for the block before telling the user it is still pending */
  confirmTimeoutMs?: number;
  /** how long to wait for the chain reader to show the new state after the block */
  visibleTimeoutMs?: number;
};

const short = (h: string) => `${h.slice(0, 10)}…`;

async function waitForBlock(d: WriteDeps, txHash: string, ttlSlot: number): Promise<TxStatus> {
  const every = d.pollMs ?? 6000;
  const limit = d.confirmTimeoutMs ?? 240_000;
  for (let waited = 0; ; waited += every) {
    let st: TxStatus | null = null;
    try { st = await d.get<TxStatus>(`/api/cardano/tx/status/${txHash}?ttl=${ttlSlot}`); } catch { /* a blip: keep polling */ }
    if (st && st.state !== "pending") return st;
    if (waited >= limit) return { state: "pending" };
    await d.sleep(every);
  }
}

async function waitForLot(d: WriteDeps, lotName: string, ok: (l: LotWithHistory) => boolean): Promise<LotWithHistory | null> {
  const every = Math.min(d.pollMs ?? 6000, 4000);
  const limit = d.visibleTimeoutMs ?? 60_000;
  for (let waited = 0; ; waited += every) {
    try { const l = await d.getLot(lotName); if (l && ok(l)) return l; } catch { /* keep polling */ }
    if (waited >= limit) return null;
    await d.sleep(every);
  }
}

async function run(d: WriteDeps, prepareBody: object, ok: (l: LotWithHistory, p: PreparedTx) => boolean): Promise<LotWithHistory> {
  let reported = false;
  const fail = (text: string, txHash?: string): never => { reported = true; d.progress({ phase: "failed", text, txHash }); throw new Error(text); };
  try {
    d.progress({ phase: "preparing", text: "Building the transaction on the server…" });
    const address = await d.addressHex();
    const p = await d.post<PreparedTx>("/api/cardano/tx/prepare", { ...prepareBody, address });

    d.progress({ phase: "signing", text: "Check the details and approve in your wallet.", details: p.summary });
    const witnessSet = await d.sign(p.unsignedTx);

    d.progress({ phase: "submitting", text: "Sending the signed transaction…", txHash: p.txHash });
    await d.post("/api/cardano/tx/submit", { unsignedTx: p.unsignedTx, witnessSet, token: p.token });
    d.savePending({ txHash: p.txHash, ttlSlot: p.ttlSlot, kind: p.kind, lotName: p.lotName });

    d.progress({ phase: "confirming", text: "Submitted. Waiting for the next block (usually under a minute)…", txHash: p.txHash });
    const st = await waitForBlock(d, p.txHash, p.ttlSlot);
    if (st.state === "expired") {
      d.savePending(null);
      return fail("The transaction expired before it was included in a block. Nothing changed on chain; you can try again.", p.txHash);
    }
    if (st.state === "pending")
      return fail(`Submitted (${short(p.txHash)}) but not confirmed yet. It may still confirm: reload the page in a minute. Do not repeat the step until you have checked.`, p.txHash);
    d.savePending(null);
    if (st.validContract === false) return fail(`The transaction was included but the script refused it (${short(p.txHash)}); the lot did not change.`, p.txHash);

    d.progress({ phase: "confirming", text: "Confirmed on chain. Reading the lot…", txHash: p.txHash });
    const lot = await waitForLot(d, p.lotName, (l) => ok(l, p));
    if (!lot) return fail(`Confirmed (${short(p.txHash)}), but the chain reader has not caught up yet. Reload in a few seconds.`, p.txHash);
    d.progress({ phase: "done", text: "Recorded on Cardano Preprod.", txHash: p.txHash });
    return lot;
  } catch (e) {
    // fail() already reported its own message (with the tx id); anything else (decline, server refusal) is reported here
    if (!reported) d.progress({ phase: "failed", text: (e as Error).message });
    throw e;
  }
}

export function mintWithWallet(d: WriteDeps, _signer: Party, input: NewLotInput): Promise<LotWithHistory> {
  return run(d, { kind: "mint", lot: input }, () => true);
}

export function advanceWithWallet(d: WriteDeps, _signer: Party, lotName: string, note: string, sale?: Sale, saleSource?: SaleSource): Promise<LotWithHistory> {
  return run(d, { kind: "advance", lotName, advance: { note, sale, saleSource } }, (l, p) => l.stage === (p.toStage as Stage));
}

/**
 * After a reload: finds out what became of a transaction that was submitted but not yet confirmed.
 * Reports through `progress`; clears the pending marker once the transaction is confirmed or can never confirm.
 */
export async function resumePending(d: WriteDeps, p: PendingTx): Promise<"confirmed" | "expired" | "pending"> {
  d.progress({ phase: "confirming", text: `Checking the transaction you submitted earlier (${short(p.txHash)})…`, txHash: p.txHash });
  const st = await waitForBlock(d, p.txHash, p.ttlSlot);
  if (st.state === "confirmed") {
    d.savePending(null);
    if (st.validContract === false) { d.progress({ phase: "failed", text: `The earlier transaction (${short(p.txHash)}) was included but the script refused it.`, txHash: p.txHash }); return "confirmed"; }
    d.progress({ phase: "done", text: "Your earlier transaction is confirmed on Cardano Preprod.", txHash: p.txHash });
    return "confirmed";
  }
  if (st.state === "expired") {
    d.savePending(null);
    d.progress({ phase: "failed", text: `The earlier transaction (${short(p.txHash)}) expired without being included. Nothing changed on chain.`, txHash: p.txHash });
    return "expired";
  }
  d.progress({ phase: "failed", text: `The earlier transaction (${short(p.txHash)}) is still not confirmed. Reload later; do not repeat the step yet.`, txHash: p.txHash });
  return "pending";
}
