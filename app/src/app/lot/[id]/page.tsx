"use client";

// Public scan page: what a buyer abroad sees after scanning the QR code on the pack. Built as a passport data page.
// On chain: reads the NFT's tx history + inline datums via the server routes.

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { CheckIcon, CopyIcon, GavelIcon } from "@/components/Icons";
import { StageBadge, StageBar, Timeline } from "@/components/Journey";
import { Mrz, Rosette, Seal, Specimen } from "@/components/Security";
import { getSource, isChainMode } from "@/lib/data";
import { isManualSale, MANUAL_PREFIX } from "@/lib/cardano/saleHandoff";
import { STAGES, type LotWithHistory } from "@/lib/types";
import { lotCode } from "@/lib/lotCode";

type ChainExtra = { chain?: { historyOk: boolean; problems: string[] } };
const d = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;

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
      <div className="wrap py-16">
        <div className="notice notice-danger enter mx-auto max-w-lg space-y-3">
          <p><b>Could not read this passport.</b> {error}</p>
          <button className="btn-ghost" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>Try again</button>
        </div>
      </div>
    );
  if (lot === undefined)
    return (
      <div className="wrap py-10" role="status" aria-label="Reading passport">
        <div className="tint-light h-24 animate-pulse rounded-doc" />
        <div className="mt-4 h-80 animate-pulse rounded-doc bg-paper-deep" />
      </div>
    );
  if (lot === null)
    return (
      <div className="wrap py-16">
        <div className="panel-quiet mx-auto max-w-lg text-center">
          <p className="font-semibold">No passport found for this lot</p>
          <p className="mt-1 text-sm text-muted">Check the link, or scan the QR code on the pack again.</p>
        </div>
      </div>
    );

  const broken = lot.chain?.historyOk === false;
  const verified = chain && lot.chain?.historyOk === true;
  // specimen data can only claim that its steps are in order; a real verdict comes from the chain reader
  const inOrder = !chain && lot.history.length > 0 && lot.history.every((c, i) => c.stage === STAGES[i]);
  const sealText = verified ? "History checks out" : inOrder ? "Specimen · steps in order" : null;
  const fields = [
    { k: "Region", v: lot.region },
    { k: "Grade", v: lot.grade },
    { k: "Weight", v: `${lot.weightKg.toLocaleString()} kg` },
    { k: "Harvested", v: new Date(lot.harvestDate).toLocaleDateString(undefined, { dateStyle: "medium" }) },
    { k: "Estate", v: lot.estateName, wide: true },
    { k: "Signed steps", v: `${lot.history.length} of ${STAGES.length}` },
  ];

  return (
    <div className="wrap grid grid-cols-1 gap-6 py-6 sm:py-10 lg:grid-cols-[1fr_300px]">
      <article className="min-w-0 space-y-6">
        {/* ------------------------------------------------ the data page */}
        <section className="sheet overflow-hidden">
          <header className="cover rise flex items-center justify-between gap-4 px-5 py-4 sm:px-8" style={d(0)}>
            <p className="text-[13px] font-bold uppercase tracking-[0.18em]" style={{ fontStretch: "125%" }}>Lot passport · Ceylon tea</p>
            <p className="font-mono text-[11px] tracking-[0.12em] text-maroon-soft">{lotCode(lot.lotName)}</p>
          </header>

          <div className="underprint relative isolate px-5 pt-7 pb-6 sm:px-8 sm:pt-9">
            {!chain && <Specimen className="-z-0" />}
            <div className="relative grid gap-6 sm:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <h1 className="display rise text-[clamp(2.4rem,6vw,4.4rem)] text-ink" style={d(80)}>
                  {lot.region}
                  <span className="block text-maroon">{lot.grade}</span>
                </h1>
                <dl className="rise mt-7 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3" style={d(160)}>
                  {fields.map((f) => (
                    <div key={f.k} className={`min-w-0 ${f.wide ? "col-span-2" : ""}`}>
                      <dt className="field">{f.k}</dt>
                      <dd className="num mt-0.5 font-semibold">{f.v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              {sealText && (
                // signature moment: the guilloche engraves, then the seal locks onto its centre
                <div className="flex flex-col items-center gap-2 sm:w-60">
                  <div className="relative isolate flex h-44 w-full items-center justify-center overflow-hidden sm:h-52">
                    <Rosette engrave hair={0.36} className="pointer-events-none absolute top-1/2 left-1/2 -z-10 h-[21rem] w-[21rem] -translate-x-1/2 -translate-y-1/2" />
                    <Seal text={sealText} className="seal-lock h-28 w-28 sm:h-32 sm:w-32" />
                  </div>
                  {!chain && <p className="max-w-[15rem] text-center text-[11px] leading-snug text-muted">Demo data in this browser, not on a blockchain</p>}
                </div>
              )}
            </div>

            <div className="relative mt-8 space-y-2">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="field">Current stage</span>
                <StageBadge stage={lot.stage} size="md" />
              </div>
              <StageBar stage={lot.stage} labels animate />
            </div>
          </div>

          <div className="border-t border-rule bg-sheet px-5 py-4 sm:px-8">
            <Mrz lot={lot} />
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
          <div className="cover flex flex-wrap items-center justify-between gap-4 rounded-doc px-5 py-4 sm:px-6">
            <p className="flex items-start gap-2.5 text-sm">
              <CheckIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Sold by sealed-bid auction <b className="break-all">{lot.sale.auctionId}</b>. Losing bids were never revealed.
                {chain && /^[0-9a-f]{64}$/.test(lot.sale.auctionId) && (
                  <>
                    {" "}
                    <a className="underline underline-offset-2" href={`/api/midnight/auction/${lot.sale.auctionId}`} target="_blank" rel="noreferrer">
                      Check the public record on Midnight
                    </a>
                  </>
                )}
              </span>
            </p>
            <p className="serial text-lg text-[#8fe0b3]">LKR {lot.sale.priceLkr.toLocaleString()}/kg</p>
          </div>
        )}

        {/* ------------------------------------------------ endorsements */}
        <section className="panel sm:p-8">
          <div className="mb-6 flex items-baseline justify-between gap-3">
            <h2 className="headline text-2xl">Endorsements</h2>
            <span className="text-xs text-muted">one signature per step, oldest first</span>
          </div>
          <Timeline history={lot.history} stage={lot.stage} reveal />
        </section>
      </article>

      <aside className="space-y-4 lg:sticky lg:top-24 lg:h-fit">
        <div className="sheet flex flex-col items-center gap-4 p-6 text-center">
          <div className="bg-white p-3 ring-1 ring-rule">
            {url && <QRCodeSVG value={url} size={180} fgColor="#16181d" bgColor="#ffffff" />}
          </div>
          <p className="text-sm text-ink-2">Print this on the pack. Anyone can scan it to read this passport, with no account or app.</p>
          <button className="btn-ghost w-full" onClick={() => copy(url, "Link")}>
            <CopyIcon /> Copy link
          </button>
        </div>
        <div className="panel space-y-2">
          <div className="flex items-center justify-between">
            <p className="field">Lot token</p>
            <button className="btn-quiet text-xs" onClick={() => copy(lot.lotName, "Lot ID")} aria-label="Copy lot ID">
              <CopyIcon className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mono text-ink-2">{lot.lotName}</p>
          <p className="text-xs leading-relaxed text-muted">
            {chain
              ? "Every endorsement is a signed Cardano transaction. No one, including us, can change it."
              : "In the live version every endorsement is a signed Cardano transaction that no one can change."}
          </p>
        </div>
      </aside>
    </div>
  );
}
