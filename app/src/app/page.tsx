"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { ArrowRightIcon, LockIcon, ROLE_LABEL } from "@/components/Icons";
import { StageBadge } from "@/components/Journey";
import { Mrz, Rosette, Seal, serialNo } from "@/components/Security";
import { isChainMode } from "@/lib/data";
import { resetMockData } from "@/lib/data/mock";
import { ROLE_FOR_STAGE, STAGES, type Stage } from "@/lib/types";
import { useLots } from "@/lib/useLots";

const d = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;

const SIGNS: Record<Stage, string> = {
  Harvested: "Mints the passport with its origin: region, grade, weight and harvest date. These can never change.",
  Processed: "Records the processing at the factory: withering, rolling, firing, grading.",
  Brokered: "Catalogues the lot for sale and hands it to the auction.",
  Sold: "Writes the sealed-auction result: the winner and the winning price, nothing else.",
  Exported: "Ships it. After this the passport is frozen for good.",
};

export default function Home() {
  const router = useRouter();
  const { lots, reload, error } = useLots();
  const [lotId, setLotId] = useState("");
  const [filter, setFilter] = useState<Stage | "all">("all");
  const demo = lots?.find((l) => l.stage === "Exported") ?? lots?.[0];
  const shown = lots?.filter((l) => filter === "all" || l.stage === filter) ?? [];
  const count = (s: Stage) => lots?.filter((l) => l.stage === s).length ?? 0;
  const passportUrl = demo && typeof window !== "undefined" ? `${window.location.origin}/lot/${demo.lotName}` : "";

  function check(e: React.FormEvent) {
    e.preventDefault();
    const id = lotId.trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(id)) router.push(`/lot/${id}`);
    else toast.error("That is not a lot ID", { description: "A lot ID is 64 characters of 0-9 and a-f. Copy it from a passport, or scan the QR code on the pack." });
  }

  return (
    <>
      {/* ------------------------------------------------ the certificate */}
      <section className="wrap pt-3 pb-14 sm:pt-8">
        <div id="certificate" className="sheet underprint relative isolate overflow-hidden px-5 pt-5 pb-5 sm:px-12 sm:pt-9 sm:pb-5 lg:min-h-[calc((100svh-7.5rem)*0.88)]">
          <Rosette engrave hair={0.32} className="pointer-events-none absolute top-[86%] -right-[60%] -z-10 aspect-square h-[75%] -translate-y-1/2 sm:top-[70%] sm:-right-[38%] lg:top-1/2 lg:-right-[20%] lg:h-[min(120%,64rem)]" />

          <div className="flex flex-wrap items-start justify-between gap-4">
            <Seal text="Ceylon tea · verified" className="rise h-12 w-12 sm:h-20 sm:w-20" />
            {lots && (
              <p className="rise serial text-right text-sm sm:text-base" style={d(80)}>
                {serialNo(lots.length)}
                <span className="block font-sans text-[11px] tracking-normal text-muted">lots on the register</span>
              </p>
            )}
          </div>

          <h1 className="display rise mt-4 max-w-[13ch] text-[clamp(2.3rem,6.4vw,5.75rem)] text-ink sm:mt-8" style={d(120)}>
            Ceylon tea with a passport no one can forge.
          </h1>
          <p className="lede rise mt-3 max-sm:text-[15.5px] sm:mt-5" style={d(220)}>
            The estate, factory, broker, auction house and exporter each sign their own step on Cardano, in order. Nobody
            can change a step afterwards, so a buyer abroad can trust where the tea came from.
          </p>

          <form onSubmit={check} className="mt-5 max-w-xl sm:mt-7">
            <label htmlFor="lot-id" className="label">Check a lot</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input id="lot-id" className="input font-mono text-[13px]" placeholder="Paste a lot ID" value={lotId}
                onChange={(e) => setLotId(e.target.value)} autoComplete="off" spellCheck={false} />
              <button id="check-passport" className="btn shrink-0 px-5">Check passport</button>
            </div>
            {demo && (
              <p className="mt-3 text-sm text-ink-2">
                No ID to hand?{" "}
                <Link href={`/lot/${demo.lotName}`} className="font-semibold text-maroon underline decoration-maroon/30 hover:decoration-maroon">
                  Open the {demo.region} {demo.grade} passport
                </Link>
              </p>
            )}
          </form>

          {demo && (
            <div className="mt-8 border-t border-rule pt-4 lg:mt-10">
              <Mrz lot={demo} />
            </div>
          )}
        </div>
      </section>

      {/* ------------------------------------------------ the problem, in the field */}
      <section className="grid lg:grid-cols-[1.35fr_1fr]">
        <div className="relative min-h-[22rem] lg:min-h-[38rem]">
          <img src="/assets/img/photo-f161487770-960.jpg" srcSet="/assets/img/photo-f161487770-500.jpg 500w, /assets/img/photo-f161487770-960.jpg 960w"
            sizes="(min-width: 1024px) 58vw, 100vw" alt="Terraced rows of tea bushes on a hillside in Sri Lanka's central highlands, under a pale sky"
            className="absolute inset-0 h-full w-full object-cover" loading="lazy" />
        </div>
        <div className="cover flex flex-col justify-center px-6 py-14 sm:px-12 lg:py-20">
          <h2 className="headline text-[clamp(1.9rem,3.4vw,3rem)]">Fake &ldquo;Ceylon Tea&rdquo; undercuts the people who grow the real thing.</h2>
          <p className="mt-6 max-w-[52ch] text-[16px] leading-relaxed text-maroon-soft">
            Tea is Sri Lanka&apos;s second-largest export. The country is working towards EU Geographical Indication status,
            which needs proof of origin. Today a lot&apos;s journey lives on paper and in private systems that a buyer in
            Europe can&apos;t check.
          </p>
          <p className="mt-4 max-w-[52ch] text-[16px] leading-relaxed text-maroon-ink">
            TeaTrail gives each lot one public record that anyone can read and no one, including us, can quietly edit.
          </p>
        </div>
      </section>

      {/* ------------------------------------------------ five signatures */}
      <section className="wrap py-20 sm:py-28">
        <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr] lg:items-end">
          <h2 className="headline text-[clamp(2rem,4vw,3.4rem)]">Five signatures, in this order and no other.</h2>
          <p className="lede lg:justify-self-end">
            Each step can only be signed by its role, and only after the one before it. A factory can&apos;t sign for a
            broker, and nobody can skip ahead. The contract refuses it.
          </p>
        </div>
        <div className="sheet mt-12 overflow-hidden">
          <div className="cover flex flex-wrap items-center justify-between gap-2 px-5 py-3 sm:px-8">
            <p className="text-[12px] font-bold uppercase tracking-[0.18em]" style={{ fontStretch: "125%" }}>Endorsement page</p>
            <p className="font-mono text-[11px] tracking-[0.12em] text-maroon-soft">5 SIGNATURES · ORDER ENFORCED</p>
          </div>
          <ol className="grid divide-y divide-rule lg:grid-cols-5 lg:divide-x lg:divide-y-0">
            {STAGES.map((s, i) => (
              <li key={s} className="flex flex-col px-5 py-6 sm:px-8 lg:px-5 lg:py-7">
                <span className="serial text-sm">{String(i + 1).padStart(2, "0")}</span>
                <p className="headline mt-3 text-xl">{s}</p>
                <p className="mt-2 text-sm leading-relaxed text-ink-2">{SIGNS[s]}</p>
                <div className="mt-auto pt-8">
                  <div className="relative h-9 border-b border-ink/55">
                    {/* the role's inked stamp, each set at its own small angle */}
                    <span className="absolute right-1 bottom-1.5 rounded-[4px] border-[1.5px] border-maroon/45 px-1.5 py-0.5 text-[10px] font-bold uppercase text-maroon/70"
                      style={{ transform: `rotate(${[-6, 3, -2, 5, -4][i]}deg)`, letterSpacing: "0.1em", fontStretch: "118%" }}>
                      {ROLE_LABEL[ROLE_FOR_STAGE[s]]}
                    </span>
                  </div>
                  <p className="field mt-1.5">Signature of the {ROLE_LABEL[ROLE_FOR_STAGE[s]].toLowerCase()}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ------------------------------------------------ the sealed auction */}
      <section className="cover">
        <div className="wrap grid gap-12 py-20 sm:py-28 lg:grid-cols-[1fr_1.1fr] lg:items-center">
          <div>
            <h2 className="headline text-[clamp(2rem,4vw,3.4rem)]">Bids stay sealed. Only the winner is ever revealed.</h2>
            <p className="mt-6 max-w-[50ch] text-[16px] leading-relaxed text-maroon-soft">
              The lot is sold in a sealed-bid auction on Midnight. Each bid is stored as a hash, and a zero-knowledge proof
              checks it is above the reserve without showing it. When the auction closes, the winner and the winning price
              go onto the passport. Losing bids are never revealed, to anyone.
            </p>
            <Link href="/auction" className="btn-light mt-8">Run the sealed auction <ArrowRightIcon /></Link>
          </div>

          <figure className="rounded-doc border border-maroon-ink/15 bg-maroon-deep/60 p-5 sm:p-7" aria-label="Demonstration of a sealed auction">
            <div className="flex items-center justify-between text-xs text-maroon-soft">
              <span>Public state</span>
              <span className="rounded-doc border border-maroon-ink/25 px-1.5 py-0.5 uppercase tracking-[0.1em]">Demonstration</span>
            </div>
            <ul className="mt-5 space-y-2">
              {["9f2c41e07d", "4b81aa3c95", "e07d52c1b8"].map((h, i) => (
                <li key={h} className="tint flex items-center gap-3 rounded-ctl px-3.5 py-3 font-mono text-xs">
                  <LockIcon className="h-3.5 w-3.5 shrink-0 text-maroon-soft" />
                  <span className="text-maroon-soft">Bid {i + 1}</span>
                  <span className="min-w-0 flex-1 truncate text-maroon-ink/80">{h}…</span>
                  <span className="text-maroon-soft">amount sealed</span>
                </li>
              ))}
            </ul>
            <div className="mt-6 grid grid-cols-2 gap-4 border-t border-maroon-ink/15 pt-5">
              <div>
                <p className="text-xs text-maroon-soft">Price came down to</p>
                <p className="serial mt-1 text-xl text-[#8fe0b3]">LKR 1,450</p>
              </div>
              <div>
                <p className="text-xs text-maroon-soft">Winner</p>
                <p className="mt-1 text-lg font-semibold text-maroon-ink">Bidder B</p>
              </div>
            </div>
          </figure>
        </div>
      </section>

      {/* ------------------------------------------------ the register */}
      <section className="wrap py-20 sm:py-28" id="register">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="headline text-[clamp(2rem,4vw,3.4rem)]">The register</h2>
            {lots && (
              <p className="num mt-2 text-ink-2">
                {lots.length} {lots.length === 1 ? "lot" : "lots"} · {count("Exported")} exported
                {!isChainMode() && <span className="text-muted"> · specimen data stored in this browser</span>}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isChainMode() && (
              <button className="btn-quiet text-xs" onClick={() => { resetMockData(); reload(); }}>Reset demo data</button>
            )}
            <Link href="/estate" className="btn">New lot passport</Link>
          </div>
        </div>

        {lots && lots.length > 0 && (
          <div className="mt-8 flex flex-wrap gap-1.5" role="group" aria-label="Filter by stage">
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
          <div className="notice notice-danger enter mt-6 flex flex-wrap items-center gap-3">
            <p className="flex-1">Could not read the lots: {error}</p>
            <button className="btn-ghost" onClick={reload}>Try again</button>
          </div>
        )}
        {!lots && !error && <div className="tint-light mt-6 h-40 animate-pulse rounded-doc" role="status" aria-label="Loading lots" />}
        {lots?.length === 0 && (
          <div className="panel-quiet mt-6 text-center">
            <p className="font-semibold">The register is empty</p>
            <p className="mt-1 text-sm text-muted">An estate issues the first passport on the Estate page.</p>
          </div>
        )}

        {shown.length > 0 && (
          <div className="mt-4 overflow-hidden rounded-doc border border-rule bg-sheet">
            <div className="hidden grid-cols-[6rem_1.4fr_1.2fr_6rem_8rem_2rem] gap-4 border-b border-rule px-5 py-2.5 md:grid">
              {["Nº", "Lot", "Estate", "Weight", "Stage", ""].map((h) => <span key={h} className="field">{h}</span>)}
            </div>
            <ul className="divide-y divide-rule">
              {shown.map((lot) => {
                const n = (lots ?? []).indexOf(lot) + 1;
                return (
                  <li key={lot.lotName}>
                    <Link href={`/lot/${lot.lotName}`}
                      className="group grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-5 py-4 transition-colors duration-150 hover:bg-paper md:grid-cols-[6rem_1.4fr_1.2fr_6rem_8rem_2rem]">
                      <span className="serial text-xs md:text-sm">{serialNo(n)}</span>
                      <span className="col-start-1 font-semibold md:col-start-auto">{lot.region} <span className="font-normal text-ink-2">{lot.grade}</span></span>
                      <span className="col-start-1 truncate text-sm text-ink-2 md:col-start-auto">{lot.estateName}</span>
                      <span className="num hidden text-sm md:block">{lot.weightKg.toLocaleString()} kg</span>
                      <span className="col-start-2 row-span-2 row-start-1 md:col-start-auto md:row-span-1 md:row-start-auto"><StageBadge stage={lot.stage} /></span>
                      <ArrowRightIcon className="hidden h-4 w-4 text-muted transition-transform duration-200 ease-out group-hover:translate-x-0.5 group-hover:text-maroon md:block" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      {/* ------------------------------------------------ close: one link for the buyer */}
      <section className="border-t border-rule bg-paper-deep">
        <div className="wrap grid gap-10 py-20 sm:py-24 lg:grid-cols-[1fr_auto_0.9fr] lg:items-center">
          <div>
            <h2 className="headline text-[clamp(2rem,4vw,3.4rem)]">Hand a buyer one link.</h2>
            <p className="lede mt-5">
              Print the QR code on the pack. Whoever scans it sees the whole journey, every signature and the auction
              result, with no account and no app.
            </p>
            <div className="mt-8 flex flex-wrap gap-2">
              {demo && <Link href={`/lot/${demo.lotName}`} className="btn">Open a passport <ArrowRightIcon /></Link>}
              <Link href="/estate" className="btn-ghost">Issue a new one</Link>
            </div>
          </div>
          {passportUrl && (
            <div className="sheet justify-self-start p-5 lg:justify-self-center">
              <QRCodeSVG value={passportUrl} size={168} fgColor="#16181d" bgColor="#fbfcf8" />
              <p className="mt-3 text-center text-xs text-muted">{demo!.region} {demo!.grade}</p>
            </div>
          )}
<img src="/assets/img/photo-f90482374-500.jpg" width={500} height={333}
            alt="A white colonial-era tea factory with rows of tall windows, set among tea bushes and trees on a Sri Lankan estate"
            className="hidden aspect-[4/3] w-full rounded-doc object-cover lg:block" loading="lazy" />
        </div>
      </section>
    </>
  );
}
