// A tiny store that tells the UI what the current wallet transaction is doing (so a 30-second wait for a
// block is never a silent spinner), and remembers a submitted-but-unconfirmed transaction across reloads.
import { useSyncExternalStore } from "react";

export type TxPhase = "idle" | "preparing" | "signing" | "submitting" | "confirming" | "done" | "failed";
export type TxProgressState = { phase: TxPhase; text: string; txHash?: string; /** what the user is approving, one line each */ details?: string[] };

let state: TxProgressState = { phase: "idle", text: "" };
const listeners = new Set<() => void>();

export function setTxProgress(next: TxProgressState) {
  state = next;
  listeners.forEach((l) => l());
}
export const clearTxProgress = () => setTxProgress({ phase: "idle", text: "" });

export function useTxProgress(): TxProgressState {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => state, () => state);
}

export type PendingTx = { txHash: string; ttlSlot: number; kind: "mint" | "advance"; lotName: string };
const KEY = "teatrail-chain-pending";

export function readPending(): PendingTx | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return v && /^[0-9a-f]{64}$/.test(v.txHash) && Number.isSafeInteger(v.ttlSlot) ? (v as PendingTx) : null;
  } catch { return null; }
}
export function writePending(p: PendingTx | null) {
  try { if (p) localStorage.setItem(KEY, JSON.stringify(p)); else localStorage.removeItem(KEY); } catch { /* storage unavailable: progress still shows, just no resume after reload */ }
}
