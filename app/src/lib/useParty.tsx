"use client";

// Who you are acting as. Mock mode: pick a fake party. Chain mode (NEXT_PUBLIC_DATA_SOURCE=chain): the parties
// are the five role keys registered in the deployment (id = payment key hash); with a wallet connected, the
// party IS the wallet's role (the picker locks) and without one you can still look around as any role.

import { createContext, useContext, useEffect, useState } from "react";
import { fetchChainConfig } from "./data/cardano";
import { isChainMode } from "./data";
import { PARTIES } from "./data/mock";
import type { RoleName } from "./cardano/script";
import type { Party } from "./types";
import { useWallet } from "./useWallet";

type PartyCtx = {
  party: Party;
  parties: Party[];
  setPartyId: (id: string) => void;
  chainError: string | null;
  /** the wallet decides the party (the picker is locked) */
  locked: boolean;
  /** the server can build wallet transactions (chain mode) */
  writable: boolean;
  writeError: string | null;
};

const Ctx = createContext<PartyCtx>({ party: PARTIES[0], parties: PARTIES, setPartyId: () => {}, chainError: null, locked: false, writable: true, writeError: null });

export function PartyProvider({ children }: { children: React.ReactNode }) {
  const chain = isChainMode();
  const [parties, setParties] = useState<Party[]>(chain ? [] : PARTIES);
  const [chainError, setChainError] = useState<string | null>(null);
  const [writable, setWritable] = useState(!chain);
  const [writeError, setWriteError] = useState<string | null>(null);
  const { connected } = useWallet();
  const [id, setId] = useState(() => {
    try {
      const saved = localStorage.getItem(chain ? "teatrail-chain-party" : "teatrail-party");
      if (saved) return saved;
    } catch {}
    return chain ? "" : PARTIES[0].id;
  });

  useEffect(() => {
    if (!chain) return;
    fetchChainConfig().then((c) => { setParties(c.parties); setWritable(c.writable); setWriteError(c.writeError); }, (e) => setChainError((e as Error).message));
  }, [chain]);

  const setPartyId = (v: string) => {
    setId(v);
    try {
      localStorage.setItem(chain ? "teatrail-chain-party" : "teatrail-party", v);
    } catch {}
  };
  const walletParty = chain && connected?.role ? parties.find((p) => p.role === connected.role) : undefined;
  const party = walletParty ?? parties.find((p) => p.id === id) ?? parties[0] ?? PARTIES[0];
  return <Ctx.Provider value={{ party, parties, setPartyId, chainError, locked: !!walletParty, writable, writeError }}>{children}</Ctx.Provider>;
}

export const useParty = () => useContext(Ctx);

/**
 * Can this person record the step that needs `role` right now? Mock mode: always. Chain mode: only with a wallet
 * connected whose key is that role. `reason` says what to do otherwise, in words.
 */
export function useWriteGate(role: RoleName | null): { ready: boolean; reason: string | null } {
  const { writable, writeError } = useParty();
  const { connected } = useWallet();
  if (!isChainMode()) return { ready: true, reason: null };
  if (!writable) return { ready: false, reason: `This server cannot build wallet transactions${writeError ? `: ${writeError}` : "."}` };
  if (!connected) return { ready: false, reason: "Connect your wallet (top right) to sign this step." };
  if (!connected.role) return { ready: false, reason: `${connected.name} is connected, but this account is not one of the registered roles. Switch accounts in the wallet.` };
  if (role && connected.role !== role) return { ready: false, reason: `This step needs the ${role} account, but your wallet is the ${connected.role}. Switch accounts in ${connected.name}, then reconnect.` };
  return { ready: true, reason: null };
}
