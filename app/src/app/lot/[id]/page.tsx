"use client";

// Public scan page: what a buyer in Europe sees after scanning the QR code on the pack.
// On chain: reads the NFT's tx history + inline datums via the server routes.

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { CheckIcon, CopyIcon, GavelIcon, ShieldIcon } from "@/components/Icons";
import { StageBadge, StageBar, Timeline } from "@/components/Journey";
import { getSource, isChainMode } from "@/lib/data";
import { isManualSale, MANUAL_PREFIX } from "@/lib/cardano/saleHandoff";
import type { LotWithHistory } from "@/lib/types";

type ChainExtra = { chain?: { historyOk: boolean; problems: string[] } };
const rise = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Copy is not available in this browser.");
  }
}

export default function LotPage() {
  const { id } = useParams<{ id: string }>();
  const [lot, setLot] = useState<(LotWithHistory & ChainExtra) | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = window.location.href;
  const chain = isChainMode();

  useEffect(() => {
    getSource().getLot(id).then(
      (l) => { setError(null); setLot(l); },
      (e) => setError((e as Error).message),
    );
  }, [id, attempt]);

  if (error && lot === undefined)
    return (
      <div className="mx-auto max-w-lg notice notice-danger enter space-y-3">
        <p><b>Could not read this passport.</b> {error}</p>
        <button className="btn-ghost" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>Try again</button>
      </div>
    );
  if (lot === undefined)
    return (
      <div className="mx-auto max-w-5xl space-y-4" role="status" aria-label="Reading passport">
        <div className="h-4 w-40 animate-pulse rounded bg-line" />
        <div className="h-10 w-72 animate-pulse rounded bg-line" />
        <div className="card h-64 animate-pulse bg-paper/60" />
      </div>
    );
  if (lot === null)
    return (
      <div className="card-quiet mx-auto max-w-lg text-center">
        <p className="font-medium">No passport found for this lot</p>
        <p className="mt-1 text-sm text-muted">Check the link, or scan the QR code on the pack again.</p>
      </div>
    );

  const broken = lot.chain?.historyOk === false;
  const verified = chain && lot.chain?.historyOk === true;
  const facts = [
    { k: "Estate", v: lot.estateName },
    { k: "Weight", v: `${lot.weightKg.toLocaleString()} kg` },
    { k: "Harvested", v: new Date(lot.harvestDate).toLocaleDateString(undefined, { dateStyle: "medium" }) },
  ];

  return (
    <div className="mx-auto grid max-w-5xl grid-cols-1 gap-6 lg:grid-cols-[1fr_280px]">
      <div className="min-w-0 space-y-6">
        <section className="card overflow-hidden p-0">
          <div className="relative border-b border-line bg-gradient-to-b from-gold-soft/70 to-paper px-5 pt-6 pb-5 sm:px-7 sm:pt-8">
            <div className="rise flex flex-wrap items-center gap-2" style={rise(0)}>
              <p className="eyebrow text-gold">Ceylon tea · Lot passport</p>
              {verified && (
                <span className="inline-flex items-center gap-1 rounded-full bg-leaf px-2 py-0.5 text-[11px] font-medium text-white">
                  <ShieldIcon className="h-3 w-3" /> History checks out
                </span>
              )}
              {!chain && (
                <span className="rounded-full bg-gold-soft px-2 py-0.5 text-[11px] font-medium text-gold" title="This passport is fake data stored in your browser.">
                  Demo data · not on a blockchain
                </span>
              )}
            </div>
            <h1 className="display rise mt-3 text-4xl sm:text-5xl" style={rise(60)}>
              {lot.region} <span className="text-gold">{lot.grade}</span>
            </h1>
            <dl className="rise mt-6 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-[2fr_1fr_1fr]" style={rise(110)}>
              {facts.map((f, i) => (
                <div key={f.k} className={`min-w-0 ${i === 0 ? "col-span-2 sm:col-span-1" : ""}`}>
                  <dt className="text-xs text-muted">{f.k}</dt>
                  <dd className="num font-medium">{f.v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="space-y-2 px-5 py-5 sm:px-7">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-muted">Current stage</span>
              <StageBadge stage={lot.stage} size="md" />
            </div>
            <StageBar stage={lot.stage} labels animate />
          </div>
        </section>

        {broken && (
          <div className="notice notice-danger" role="alert">
            <b>This lot&apos;s on-chain history did not check out.</b> {lot.chain!.problems.join(" ")}
          </div>
        )}

        {lot.sale && isManualSale(lot.sale) && (
          <div className="notice notice-warn flex gap-3">
            <GavelIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              <b>Demo sale, entered by hand.</b> Recorded at <span className="num">LKR {lot.sale.priceLkr.toLocaleString()}/kg</span> to{" "}
              {lot.sale.winner} (reference {lot.sale.auctionId.slice(MANUAL_PREFIX.length)}). This is not the result of a sealed-bid auction.
            </p>
          </div>
        )}
        {lot.sale && !isManualSale(lot.sale) && (
          <div className="notice notice-ok flex gap-3">
            <CheckIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              Sold by sealed-bid auction <b className="break-all">{lot.sale.auctionId}</b> at{" "}
              <b className="num">LKR {lot.sale.priceLkr.toLocaleString()}/kg</b>. Losing bids were never revealed.
            </p>
          </div>
        )}

        <section className="card sm:p-7">
          <div className="mb-5 flex items-baseline justify-between gap-3">
            <h2 className="title">Journey</h2>
            <span className="num text-xs text-muted">{lot.history.length} of 5 steps signed</span>
          </div>
          <Timeline history={lot.history} stage={lot.stage} reveal />
        </section>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-24 lg:h-fit">
        <div className="card flex flex-col items-center gap-4 text-center">
          <div className="rounded-xl border border-line bg-white p-3">
            {url && <QRCodeSVG value={url} size={176} fgColor="#15382a" bgColor="#ffffff" />}
          </div>
          <p className="text-xs text-muted">Print this on the pack. Anyone can scan it to see this page, with no account or app.</p>
          <button className="btn-ghost w-full" onClick={() => copy(url, "Link")}>
            <CopyIcon /> Copy link
          </button>
        </div>
        <div className="card space-y-2">
          <div className="flex items-center justify-between">
            <p className="eyebrow">Lot token</p>
            <button className="btn-quiet text-xs" onClick={() => copy(lot.lotName, "Lot ID")} aria-label="Copy lot ID">
              <CopyIcon className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mono text-ink/80">{lot.lotName}</p>
          <p className="text-xs text-muted">
            {chain
              ? "Every step above is a signed Cardano transaction. No one, including us, can change it."
              : "In the live version every step is a signed Cardano transaction that no one can change."}
          </p>
        </div>
      </aside>
    </div>
  );
}
