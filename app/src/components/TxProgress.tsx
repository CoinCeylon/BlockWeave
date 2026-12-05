"use client";

import { clearTxProgress, useTxProgress } from "@/lib/txProgress";

/** What the current wallet transaction is doing. Shown under the nav so a wait for a block is never silent. */
export function TxProgress() {
  const p = useTxProgress();
  if (p.phase === "idle") return null;
  const tone = p.phase === "failed" ? "border-danger-line bg-danger-soft text-danger" : p.phase === "done" ? "border-leaf bg-leaf-soft text-leaf" : "border-line bg-paper text-ink";
  const finished = p.phase === "done" || p.phase === "failed";
  return (
    <div role="status" aria-live="polite" className={`enter mx-auto mt-4 w-[calc(100%-2.5rem)] max-w-5xl rounded-lg border px-4 py-3 text-sm ${tone}`}>
      <div className="flex items-start gap-3">
        <div className="flex-1 space-y-1">
          <p className="font-medium">{p.text}</p>
          {p.details && p.phase === "signing" && (
            <ul className="list-disc pl-5 text-xs">
              {p.details.map((d) => <li key={d}>{d}</li>)}
            </ul>
          )}
          {p.txHash && (
            <p className="mono break-all text-xs opacity-80">
              tx{" "}
              <a className="underline" href={`https://preprod.cardanoscan.io/transaction/${p.txHash}`} target="_blank" rel="noreferrer">{p.txHash}</a>
            </p>
          )}
        </div>
        {finished && <button className="text-xs underline" onClick={clearTxProgress}>Dismiss</button>}
      </div>
    </div>
  );
}
