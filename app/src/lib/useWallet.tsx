"use client";

// The connected CIP-30 wallet (chain mode only; in mock mode this is inert). The wallet's payment key decides
// which registered role you act as: the server maps the address to a role, so the UI never guesses.

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { connectWallet, disconnectWallet, installedWallets, reconnectWallet, type InstalledWallet } from "./cardano/browserWallet";
import { resumePending } from "./cardano/chainWrite";
import { isChainMode } from "./data";
import { writeDeps } from "./data/cardano";
import type { RoleName } from "./cardano/script";
import { readPending } from "./txProgress";

export type ConnectedWallet = { id: string; name: string; address: string; pkh: string; role: RoleName | null };

type WalletCtx = {
  installed: InstalledWallet[];
  connected: ConnectedWallet | null;
  busy: boolean;
  error: string | null;
  connect(id: string): Promise<void>;
  disconnect(): void;
  /** look for wallet extensions again (they can inject after the page loaded) */
  refresh(): void;
};

const Ctx = createContext<WalletCtx>({ installed: [], connected: null, busy: false, error: null, connect: async () => {}, disconnect: () => {}, refresh: () => {} });
const KEY = "teatrail-chain-wallet";

async function identify(addressHex: string): Promise<{ address: string; pkh: string; role: RoleName | null }> {
  const res = await fetch("/api/cardano/wallet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: addressHex }), cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? "The server could not read the wallet address.");
  return body;
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const chain = isChainMode();
  const [installed, setInstalled] = useState<InstalledWallet[]>([]);
  const [connected, setConnected] = useState<ConnectedWallet | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const adopt = useCallback(async (w: { id: string; name: string; addressHex: string }) => {
    const who = await identify(w.addressHex);
    setConnected({ id: w.id, name: w.name, ...who });
    try { localStorage.setItem(KEY, w.id); } catch {}
  }, []);

  useEffect(() => {
    if (!chain) return;
    // wallet extensions inject a moment after load: look now, then again shortly
    const look = () => setInstalled(installedWallets());
    look();
    const t = [setTimeout(look, 400), setTimeout(look, 1500)];
    let saved: string | null = null;
    try { saved = localStorage.getItem(KEY); } catch {}
    if (saved) {
      const id = saved;
      const retry = setTimeout(() => { reconnectWallet(id).then((w) => (w ? adopt(w) : undefined)).catch(() => {}); }, 600);
      t.push(retry);
    }
    const pending = readPending();
    if (pending) resumePending(writeDeps(), pending).catch(() => {});
    return () => t.forEach(clearTimeout);
  }, [chain, adopt]);

  const connect = useCallback(async (id: string) => {
    setBusy(true);
    setError(null);
    try { await adopt(await connectWallet(id)); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }, [adopt]);

  const disconnect = useCallback(() => {
    disconnectWallet();
    setConnected(null);
    setError(null);
    try { localStorage.removeItem(KEY); } catch {}
  }, []);

  const refresh = useCallback(() => setInstalled(installedWallets()), []);

  return <Ctx.Provider value={{ installed, connected, busy, error, connect, disconnect, refresh }}>{children}</Ctx.Provider>;
}

export const useWallet = () => useContext(Ctx);
