import { isChainMode } from "@/lib/data";
import { ROLE_FOR_STAGE, STAGES, type Checkpoint, type Stage } from "@/lib/types";
import { ExternalIcon, ROLE_LABEL, STAGE_ICON } from "./Icons";

const fmt = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function StageBadge({ stage, size = "sm" }: { stage: Stage; size?: "sm" | "md" }) {
  const Icon = STAGE_ICON[stage];
  const done = stage === "Exported";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full font-medium ${size === "md" ? "px-2.5 py-1 text-xs" : "px-2 py-0.5 text-[11px]"} ${
        done ? "bg-leaf text-white" : "bg-leaf-soft text-leaf-deep"
      }`}
    >
      <Icon className="h-3 w-3" />
      {stage}
    </span>
  );
}

/** Five segments, one per stage. `labels` names them; `animate` fills them once (first view of a passport). */
export function StageBar({ stage, labels = false, animate = false }: { stage: Stage; labels?: boolean; animate?: boolean }) {
  const at = STAGES.indexOf(stage);
  return (
    <div aria-label={`Stage ${at + 1} of ${STAGES.length}: ${stage}`} role="img">
      <div className="flex gap-1">
        {STAGES.map((s, i) => (
          <div key={s} className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
            {i <= at && (
              <div className={`h-full rounded-full bg-leaf ${animate ? "fill-in" : ""}`} style={animate ? ({ "--d": `${120 + i * 70}ms` } as React.CSSProperties) : undefined} />
            )}
          </div>
        ))}
      </div>
      {labels && (
        <div className="mt-1.5 flex gap-1">
          {STAGES.map((s, i) => (
            <span key={s} className={`flex-1 truncate text-[11px] ${i === at ? "font-semibold text-ink" : i < at ? "text-leaf" : "text-muted"}`}>
              {s}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The public journey: each signed checkpoint, then the stages still to come (dimmed), so a buyer sees how far the
 * lot has travelled. `reveal` plays a one-off entrance (the scan page is a first-visit moment).
 */
export function Timeline({ history, stage, reveal = false }: { history: Checkpoint[]; stage: Stage; reveal?: boolean }) {
  const chain = isChainMode();
  const upcoming = STAGES.slice(STAGES.indexOf(stage) + 1);
  // shrinking gaps read as a wave, not a metronome (choreograph: non-uniform stagger, total < ~400ms)
  const delay = (i: number) => ({ "--d": `${Math.round(120 + 90 * Math.log2(i + 1))}ms` }) as React.CSSProperties;
  return (
    <ol className="relative">
      {history.map((c, i) => {
        const Icon = STAGE_ICON[c.stage];
        const last = i === history.length - 1 && upcoming.length === 0;
        return (
          <li key={c.txHash} className={`relative flex gap-4 pb-6 ${reveal ? "rise" : ""}`} style={reveal ? delay(i) : undefined}>
            {!last && <span className="absolute top-9 bottom-0 left-[17px] w-px bg-leaf/25" aria-hidden />}
            <span className="relative z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-leaf text-white ring-4 ring-paper">
              <Icon className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <p className="font-medium">
                  {c.stage}
                  <span className="font-normal text-muted"> · {c.byName}</span>
                </p>
                <time className="num text-xs text-muted" dateTime={new Date(c.at).toISOString()}>{fmt(c.at)}</time>
              </div>
              {c.note && <p className="mt-1 text-sm text-ink/80">{c.note}</p>}
              {chain ? (
                <a className="mono mt-1.5 inline-flex items-center gap-1 text-muted underline decoration-line underline-offset-2 hover:text-leaf"
                  href={`https://preprod.cardanoscan.io/transaction/${c.txHash}`} target="_blank" rel="noreferrer">
                  tx {c.txHash.slice(0, 14)}… <ExternalIcon className="h-3 w-3" />
                  <span className="sr-only">(opens the public Cardano explorer)</span>
                </a>
              ) : (
                <p className="mono mt-1.5 text-muted">tx {c.txHash.slice(0, 14)}…</p>
              )}
            </div>
          </li>
        );
      })}
      {upcoming.map((s, j) => {
        const Icon = STAGE_ICON[s];
        const last = j === upcoming.length - 1;
        return (
          <li key={s} className={`relative flex gap-4 pb-6 last:pb-0 ${reveal ? "rise" : ""}`} style={reveal ? delay(history.length + j) : undefined}>
            {!last && <span className="absolute top-9 bottom-0 left-[17px] w-px border-l border-dashed border-line-strong" aria-hidden />}
            <span className="relative z-10 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-dashed border-line-strong bg-paper text-muted ring-4 ring-paper">
              <Icon className="h-4 w-4" />
            </span>
            <div className="pt-1.5">
              <p className="text-sm text-muted">
                {s} <span className="text-muted/80">· waiting for the {ROLE_LABEL[ROLE_FOR_STAGE[s]].toLowerCase()}</span>
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The five-step story, for explaining the product (home page). */
export function JourneyExplainer() {
  return (
    <ol className="grid grid-cols-5 gap-1 sm:gap-2">
      {STAGES.map((s, i) => {
        const Icon = STAGE_ICON[s];
        return (
          <li key={s} className="flex flex-col items-center gap-2 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-leaf-soft text-leaf">
              <Icon className="h-[18px] w-[18px]" />
            </span>
            <span className="text-[10px] leading-tight font-medium text-ink sm:text-xs">{s}</span>
            <span className="hidden text-[11px] text-muted sm:block">{ROLE_LABEL[ROLE_FOR_STAGE[s]]}</span>
            <span className="sr-only">{i < STAGES.length - 1 ? ", then" : ""}</span>
          </li>
        );
      })}
    </ol>
  );
}

