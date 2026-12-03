"use client";

// Mock "wallet": pick which party you're acting as. In chain mode (NEXT_PUBLIC_DATA_SOURCE=chain) the
// parties are the five role keys registered in the deployment (id = payment key hash) until wallet connect
// exists; then this becomes the connected Lace account and the role comes from the registry.

import { createContext, useContext, useEffect, useState } from "react";
import { fetchChainConfig } from "./data/cardano";
import { isChainMode } from "./data";
import { PARTIES } from "./data/mock";
import type { Party } from "./types";

const Ctx = createContext<{ party: Party; parties: Party[]; setPartyId: (id: string) => void; chainError: string | null }>({
  party: PARTIES[0],
  parties: PARTIES,
  setPartyId: () => {},
  chainError: null,
});

export function PartyProvider({ children }: { children: React.ReactNode }) {
  const chain = isChainMode();
  const [parties, setParties] = useState<Party[]>(chain ? [] : PARTIES);
  const [chainError, setChainError] = useState<string | null>(null);
  const [id, setId] = useState(() => {
    try {
      const saved = localStorage.getItem(chain ? "teatrail-chain-party" : "teatrail-party");
      if (saved) return saved;
    } catch {}
    return chain ? "" : PARTIES[0].id;
  });

  useEffect(() => {
    if (!chain) return;
    fetchChainConfig().then((c) => setParties(c.parties), (e) => setChainError((e as Error).message));
  }, [chain]);

  const setPartyId = (v: string) => {
    setId(v);
    try {
      localStorage.setItem(chain ? "teatrail-chain-party" : "teatrail-party", v);
    } catch {}
  };
  const party = parties.find((p) => p.id === id) ?? parties[0] ?? PARTIES[0];
  return <Ctx.Provider value={{ party, parties, setPartyId, chainError }}>{children}</Ctx.Provider>;
}

export const useParty = () => useContext(Ctx);
