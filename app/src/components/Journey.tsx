import { isChainMode } from "@/lib/data";
import { ROLE_FOR_STAGE, STAGES, type Checkpoint, type Stage } from "@/lib/types";
import { ExternalIcon, ROLE_LABEL, STAGE_ICON } from "./Icons";

const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A stage stamp: square, set in wide caps like an inked rubber stamp. */
export function StageBadge({ stage, size = "sm" }: { stage: Stage; size?: "sm" | "md" }) {
  const Icon = STAGE_ICON[stage];
  const done = stage === "Exported";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-md border font-semibold uppercase ${size === "md" ? "px-2 py-1 text-[11px]" : "px-1.5 py-0.5 text-[10px]"} ${
        done ? "border-ink bg-ink text-sheet" : "border-maroon/35 text-maroon"
      }`}
      style={{ fontStretch: "112%", letterSpacing: "0.08em" }}
    >
      <Icon className="h-3 w-3" />
      {stage}
    </span>
  );
}

/** Five perforated segments, one per stage. `labels` names them; `animate` fills them once. */
export function StageBar({ stage, labels = false, animate = false, tone = "maroon" }: { stage: Stage; labels?: boolean; animate?: boolean; tone?: "maroon" | "light" }) {
  const at = STAGES.indexOf(stage);
  const on = tone === "light" ? "bg-maroon-ink" : "bg-maroon";
  const off = tone === "light" ? "bg-maroon-ink/20" : "bg-rule";
  return (
    <div aria-label={`Stage ${at + 1} of ${STAGES.length}: ${stage}`} role="img">
      <div className="flex gap-[3px]">
        {STAGES.map((s, i) => (
          <div key={s} className={`h-2 flex-1 overflow-hidden rounded-full ${off}`}>
            {i <= at && (
              <div className={`h-full ${on} ${animate ? "fill-in" : ""}`} style={animate ? ({ "--d": `${300 + i * 80}ms` } as React.CSSProperties) : undefined} />
            )}
          </div>
        ))}
      </div>
      {labels && (
        <div className="mt-1.5 flex gap-[3px]">
          {STAGES.map((s, i) => (
            <span key={s} className={`flex-1 truncate text-[10.5px] ${tone === "light" ? (i <= at ? "text-maroon-ink" : "text-maroon-soft/70") : i === at ? "font-semibold text-ink" : i < at ? "text-maroon" : "text-muted"}`}>
              {s}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The journey as signed endorsements: each checkpoint a signature line with its signer, date, note and transaction;
 * stages still to come stay blank, waiting for their signer. `reveal` plays a one-off entrance (scanned passport).
 */
export function Timeline({ history, stage, reveal = false }: { history: Checkpoint[]; stage: Stage; reveal?: boolean }) {
  const chain = isChainMode();
  const upcoming = STAGES.slice(STAGES.indexOf(stage) + 1);
  const delay = (i: number) => ({ "--d": `${Math.round(140 + 95 * Math.log2(i + 1))}ms` }) as React.CSSProperties;
  return (
    <ol className="divide-y divide-rule">
      {history.map((c, i) => {
        const Icon = STAGE_ICON[c.stage];
        return (
          <li key={c.txHash} className={`grid grid-cols-[2.25rem_1fr] gap-x-4 py-5 first:pt-0 ${reveal ? "rise" : ""}`} style={reveal ? delay(i) : undefined}>
            <span className="flex h-9 w-9 items-center justify-center rounded-full border border-maroon/30 text-maroon">
              <Icon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="headline text-lg">{c.stage}</p>
                <time className="num text-xs text-muted" dateTime={new Date(c.at).toISOString()}>{fmt(c.at)}</time>
              </div>
              {c.note && <p className="mt-1 text-[15px] text-ink-2">{c.note}</p>}
              <div className="mt-3 flex flex-wrap items-end gap-x-3 gap-y-1">
                <span className="text-sm font-medium">{c.byName}</span>
                <span className="mb-1 hidden h-px min-w-8 flex-1 bg-rule-2 sm:block" aria-hidden />
                {chain ? (
                  <a className="mono inline-flex items-center gap-1 text-muted underline decoration-rule-2 hover:text-maroon"
                    href={`https://preprod.cardanoscan.io/transaction/${c.txHash}`} target="_blank" rel="noreferrer">
                    tx {c.txHash.slice(0, 12)}… <ExternalIcon className="h-3 w-3" />
                    <span className="sr-only">(opens the public Cardano explorer)</span>
                  </a>
                ) : (
                  <span className="mono text-muted">tx {c.txHash.slice(0, 12)}…</span>
                )}
              </div>
            </div>
          </li>
        );
      })}
      {upcoming.map((s, j) => {
        const Icon = STAGE_ICON[s];
        return (
          <li key={s} className={`grid grid-cols-[2.25rem_1fr] gap-x-4 py-5 ${reveal ? "rise" : ""}`} style={reveal ? delay(history.length + j) : undefined}>
            <span className="flex h-9 w-9 items-center justify-center rounded-full border border-dashed border-rule-2 text-muted">
              <Icon className="h-4 w-4" />
            </span>
            <div className="flex min-w-0 flex-wrap items-end gap-x-3 pt-1.5">
              <p className="text-[15px] text-muted">{s}</p>
              <span className="mb-1 h-px min-w-8 flex-1 border-b border-dashed border-rule-2" aria-hidden />
              <span className="text-xs text-muted">awaiting the {ROLE_LABEL[ROLE_FOR_STAGE[s]].toLowerCase()}</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
