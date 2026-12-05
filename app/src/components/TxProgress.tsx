"use client";

import { clearTxProgress, useTxProgress, type TxPhase } from "@/lib/txProgress";
import { CheckIcon, ExternalIcon } from "./Icons";

const STEPS: { phase: TxPhase; label: string }[] = [
  { phase: "preparing", label: "Build" },
  { phase: "signing", label: "Approve in wallet" },
  { phase: "submitting", label: "Send" },
  { phase: "confirming", label: "Confirm on chain" },
];

/** What the current wallet transaction is doing. Shown under the nav so a wait for a block is never silent. */
export function TxProgress() {
  const p = useTxProgress();
  if (p.phase === "idle") return null;
  const failed = p.phase === "failed";
  const done = p.phase === "done";
  const finished = done || failed;
  const at = done ? STEPS.length : STEPS.findIndex((s) => s.phase === p.phase);
  const tone = failed ? "border-danger-line bg-danger-soft text-danger" : done ? "border-leaf/30 bg-leaf-soft text-leaf-deep" : "border-line bg-paper text-ink";

  return (
    <div className="mx-auto mt-4 w-full max-w-6xl px-4 sm:px-6">
      <div role="status" aria-live="polite" className={`enter rounded-2xl border px-4 py-3.5 text-sm ${tone}`} style={{ boxShadow: "var(--shadow-card)" }}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 space-y-2.5">
            <p className="font-medium">{p.text}</p>
            {!failed && (
              <ol className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                {STEPS.map((s, i) => (
                  <li key={s.phase} className={`flex items-center gap-1.5 ${i < at ? "text-leaf" : i === at ? "font-medium text-ink" : "text-muted"}`}>
                    {i < at ? (
                      <CheckIcon className="h-3.5 w-3.5" />
                    ) : (
                      <span className={`h-2 w-2 rounded-full ${i === at ? "pulse-dot bg-leaf" : "bg-line-strong"}`} />
                    )}
                    {s.label}
                  </li>
                ))}
              </ol>
            )}
            {p.details && p.phase === "signing" && (
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                {p.details.map((d) => <li key={d}>{d}</li>)}
              </ul>
            )}
            {p.txHash && (
              <a className="mono inline-flex items-center gap-1 underline decoration-current/30 underline-offset-2 opacity-80 hover:opacity-100"
                href={`https://preprod.cardanoscan.io/transaction/${p.txHash}`} target="_blank" rel="noreferrer">
                tx {p.txHash.slice(0, 20)}… <ExternalIcon className="h-3 w-3" />
              </a>
            )}
          </div>
          {finished && <button className="btn-quiet text-xs" onClick={clearTxProgress}>Dismiss</button>}
        </div>
      </div>
    </div>
  );
}
