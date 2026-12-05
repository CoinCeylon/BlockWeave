"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRightIcon } from "@/components/Icons";
import { JourneyExplainer, StageBadge, StageBar } from "@/components/Journey";
import { isChainMode } from "@/lib/data";
import { resetMockData } from "@/lib/data/mock";
import { STAGES, type Stage } from "@/lib/types";
import { useLots } from "@/lib/useLots";

export default function Home() {
  const { lots, reload, error } = useLots();
  const [filter, setFilter] = useState<Stage | "all">("all");
  const shown = lots?.filter((l) => filter === "all" || l.stage === filter) ?? [];
  const count = (s: Stage) => lots?.filter((l) => l.stage === s).length ?? 0;

  return (
    <div className="space-y-12">
      <section className="grid items-center gap-8 lg:grid-cols-[1.15fr_1fr]">
        <div>
          <p className="eyebrow text-gold">Ceylon tea, verified</p>
          <h1 className="display mt-3 text-4xl sm:text-5xl">A passport for every lot, from estate to export.</h1>
          <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-muted">
            Each party signs its own step on Cardano, so the record can&apos;t be quietly changed. Lots are sold in a
            sealed-bid auction on Midnight, where only the winner and the winning price are ever revealed.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Link href="/estate" className="btn">Create a lot passport</Link>
            <Link href="/auction" className="btn-ghost">See the sealed auction</Link>
          </div>
        </div>
        <div className="card">
          <p className="eyebrow">How a lot travels</p>
          <div className="mt-4">
            <JourneyExplainer />
          </div>
          <p className="mt-4 border-t border-line pt-3 text-xs text-muted">
            The contract accepts each step only from the right role, in this order. A buyer scans the QR code on the pack
            to see the whole journey.
          </p>
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="title">Lots</h2>
            {lots && (
              <p className="num mt-0.5 text-sm text-muted">
                {lots.length} {lots.length === 1 ? "lot" : "lots"} · {count("Exported")} exported
              </p>
            )}
          </div>
          {!isChainMode() && (
            <button
              className="btn-quiet text-xs"
              onClick={() => {
                resetMockData();
                reload();
              }}
            >
              Reset demo data
            </button>
          )}
        </div>

        {lots && lots.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by stage">
            <button className="chip" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              All <span className="num opacity-60">{lots.length}</span>
            </button>
            {STAGES.filter((s) => count(s) > 0).map((s) => (
              <button key={s} className="chip" aria-pressed={filter === s} onClick={() => setFilter(s)}>
                {s} <span className="num opacity-60">{count(s)}</span>
              </button>
            ))}
          </div>
        )}

        {error && (
          <div className="notice notice-danger enter flex flex-wrap items-center gap-3">
            <p className="flex-1">Could not read the lots: {error}</p>
            <button className="btn-ghost" onClick={reload}>Try again</button>
          </div>
        )}

        {!lots && !error && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-label="Loading lots">
            {[0, 1, 2].map((i) => (
              <div key={i} className="card h-44 animate-pulse bg-paper/60" />
            ))}
          </div>
        )}

        {lots?.length === 0 && (
          <div className="card-quiet text-center">
            <p className="font-medium">No lots yet</p>
            <p className="mt-1 text-sm text-muted">An estate creates the first passport on the Estate page.</p>
            <Link href="/estate" className="btn mt-4">Create a lot passport</Link>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((lot) => (
            <Link key={lot.lotName} href={`/lot/${lot.lotName}`} className="card card-link group flex flex-col gap-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-display text-lg leading-tight font-semibold text-ink">{lot.region}</p>
                  <p className="mt-0.5 text-sm text-muted">
                    {lot.grade} · <span className="num">{lot.weightKg.toLocaleString()} kg</span>
                  </p>
                </div>
                <StageBadge stage={lot.stage} />
              </div>
              <StageBar stage={lot.stage} />
              <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3 text-xs text-muted">
                <span className="truncate">{lot.estateName}</span>
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-leaf">
                  Passport
                  <ArrowRightIcon className="h-3.5 w-3.5 transition-transform duration-200 ease-out group-hover:translate-x-0.5" />
                </span>
              </div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
