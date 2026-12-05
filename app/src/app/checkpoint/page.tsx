"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ArrowRightIcon, CheckIcon, LockIcon, ROLE_LABEL, STAGE_ICON } from "@/components/Icons";
import { StageBadge, StageBar } from "@/components/Journey";
import { getSource, isChainMode } from "@/lib/data";
import { nextStage } from "@/lib/rules";
import { ROLE_FOR_STAGE, type LotWithHistory } from "@/lib/types";
import { useLots } from "@/lib/useLots";
import { useParty, useWriteGate } from "@/lib/useParty";

function LotOption({ l, on, onPick }: { l: LotWithHistory; on: boolean; onPick: (name: string) => void }) {
  const n = nextStage(l.stage);
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onPick(l.lotName)}
      className={`card-link flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left ${on ? "border-leaf bg-leaf-soft/50" : "border-line bg-paper"}`}
    >
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${on ? "border-leaf bg-leaf text-white" : "border-line-strong"}`}>
        {on && <CheckIcon className="h-3 w-3" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{l.region} · {l.grade}</span>
        <span className="num block text-xs text-muted">
          {l.weightKg.toLocaleString()} kg · {n ? `next: ${n}` : "journey complete"}
        </span>
      </span>
      <StageBadge stage={l.stage} />
    </button>
  );
}

export default function CheckpointPage() {
  const { party } = useParty();
  const { lots, reload } = useLots();
  const [selected, setSelected] = useState<string>("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const nextOf = (l: LotWithHistory) => nextStage(l.stage);
  const yours = lots?.filter((l) => { const n = nextOf(l); return n && n !== "Sold" && ROLE_FOR_STAGE[n] === party.role; }) ?? [];
  const others = lots?.filter((l) => !yours.includes(l)) ?? [];
  const lot = lots?.find((l) => l.lotName === selected) ?? yours[0] ?? lots?.find((l) => l.stage !== "Exported");
  const next = lot ? nextStage(lot.stage) : null;
  const gate = useWriteGate(next ? ROLE_FOR_STAGE[next] : null);

  async function submit() {
    if (!lot) return;
    setBusy(true);
    try {
      await getSource().advanceLot(party, lot.lotName, note || `${next} by ${party.name}`);
      toast.success(`Checkpoint recorded: ${next}`, {
        description: `${lot.region} ${lot.grade} is now ${next}.`,
      });
      setNote("");
      reload();
    } catch (err) {
      toast.error("The checkpoint was not recorded", { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const NextIcon = next ? STAGE_ICON[next] : null;

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <header>
        <p className="eyebrow text-gold">Checkpoint</p>
        <h1 className="display mt-2 text-3xl sm:text-4xl">Sign your step</h1>
        <p className="mt-2 max-w-xl text-muted">
          Each party signs its own step. The contract only accepts the right role, in the right order, and nobody can
          edit a step afterwards.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-[1fr_1.1fr]">
        <section className="space-y-5">
          {!lots && <p className="text-sm text-muted" role="status">Loading lots…</p>}
          {lots && (
            <>
              <div className="space-y-2">
                <h2 className="eyebrow">Waiting on you <span className="num text-ink">· {yours.length}</span></h2>
                {yours.length === 0 ? (
                  <p className="card-quiet p-4 text-sm text-muted">
                    Nothing needs the {ROLE_LABEL[party.role].toLowerCase()} right now.
                  </p>
                ) : (
                  yours.map((l) => <LotOption key={l.lotName} l={l} on={l.lotName === lot?.lotName} onPick={setSelected} />)
                )}
              </div>
              {others.length > 0 && (
                <div className="space-y-2">
                  <h2 className="eyebrow">Other lots</h2>
                  {others.map((l) => <LotOption key={l.lotName} l={l} on={l.lotName === lot?.lotName} onPick={setSelected} />)}
                </div>
              )}
            </>
          )}
        </section>

        {lot && (
          <section className="card h-fit space-y-5 md:sticky md:top-24" aria-live="polite">
            <div>
              <p className="text-sm text-muted">{lot.estateName}</p>
              <p className="font-display text-xl font-semibold">{lot.region} {lot.grade}</p>
            </div>
            <StageBar stage={lot.stage} labels />

            {next && NextIcon ? (
              <div className="flex items-center gap-3 rounded-xl bg-cream p-3.5">
                <StageBadge stage={lot.stage} size="md" />
                <ArrowRightIcon className="h-4 w-4 shrink-0 text-muted" />
                <span className="flex min-w-0 items-center gap-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-leaf text-white">
                    <NextIcon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{next}</span>
                    <span className="block text-xs text-muted">signed by the {ROLE_LABEL[ROLE_FOR_STAGE[next]].toLowerCase()}</span>
                  </span>
                </span>
              </div>
            ) : (
              <p className="notice notice-ok flex items-center gap-2"><CheckIcon /> Journey complete. This record is frozen.</p>
            )}

            {next === "Sold" ? (
              <div className="notice notice-ok space-y-1">
                <p>The Sold step is written from the auction result, not by hand here.</p>
                <Link className="inline-flex items-center gap-1 font-medium underline underline-offset-2" href="/auction">
                  Go to the auction <ArrowRightIcon className="h-3.5 w-3.5" />
                </Link>
              </div>
            ) : (
              next && (
                <div className="space-y-4">
                  <div>
                    <label className="label" htmlFor="note">What happened at this step</label>
                    <input id="note" className="input" maxLength={256} value={note} onChange={(e) => setNote(e.target.value)}
                      placeholder="e.g. Orthodox rolling, fired 6h" />
                  </div>
                  <button className="btn w-full py-3" onClick={submit} disabled={busy || !gate.ready}>
                    {!gate.ready && <LockIcon />}
                    {busy ? "Signing…" : isChainMode() ? "Sign with my wallet" : `Sign as ${party.name}`}
                  </button>
                  {!gate.ready && <p className="text-center text-xs text-muted">{gate.reason}</p>}
                </div>
              )
            )}
          </section>
        )}
      </div>
    </div>
  );
}
