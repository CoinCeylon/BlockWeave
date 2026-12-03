"use client";

import { useCallback, useEffect, useState } from "react";
import { getSource } from "./data";
import { useTxProgress } from "./txProgress";
import type { LotWithHistory } from "./types";

export function useLots() {
  const [lots, setLots] = useState<LotWithHistory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    getSource().listLots().then(
      (l) => { setError(null); setLots([...l]); },
      (e) => setError((e as Error).message),
    );
  }, []);
  useEffect(reload, [reload]);
  // a wallet transaction just finished (here or resumed after a reload): read the chain again
  const { phase } = useTxProgress();
  useEffect(() => { if (phase === "done") reload(); }, [phase, reload]);
  return { lots, reload, error };
}
