"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import NumberFlow from "@number-flow/react";
import { toast } from "sonner";
import { ArrowRightIcon, CheckIcon, EyeIcon, GavelIcon, LockIcon, ShieldIcon } from "@/components/Icons";
import { StageBadge } from "@/components/Journey";
import { getSource, isChainMode } from "@/lib/data";
import { auctionConnected } from "@/lib/data/auction";
import { midnightEnabled, midnightName } from "@/lib/data/midnight";
import { lotCode } from "@/lib/lotCode";
import { HandoffError, MANUAL_PREFIX, manualSale, saleFromAuction } from "@/lib/cardano/saleHandoff";
import { nameOf } from "@/lib/data/mock";
import type { AuctionState } from "@/lib/types";
import { useLots } from "@/lib/useLots";
import { useParty, useWriteGate } from "@/lib/useParty";

const lkr = (n: number) => `LKR ${n.toLocaleString()}/kg`;

/** "Bidder B (demo) · 718dd4…" for a Midnight key the bidder service named, a short key alone, or the demo name. */
function bidderLabel(id: string) {
  const short = /^[0-9a-f]{64}$/.test(id) ? `${id.slice(0, 6)}…` : null;
  if (!short) return nameOf(id);
  const name = midnightName(id); // the service sends the names with getAuction; unknown keys come back short
  return name === short ? short : `${name} · ${short}`;
}

/** Shown while a Midnight step runs: the service proves and submits, and waits for a block. */
const MIDNIGHT_WAIT = "Proving and submitting on Midnight. This takes about a minute.";

const PHASES = ["Bidding", "Reveal", "Closed"] as const;

function PhaseSteps({ auction }: { auction: AuctionState | null }) {
  const at = !auction ? -1 : auction.phase === "BIDDING" ? 0 : auction.phase === "REVEAL" ? 1 : 2;
  const noSale = auction?.phase === "CLOSED" && !auction.winner;
  return (
    <ol className="flex gap-1.5" aria-label={auction ? `Auction phase: ${PHASES[Math.max(at, 0)]}${noSale ? ", no sale" : ""}` : "No auction yet"}>
      {PHASES.map((p, i) => (
        <li key={p} className="flex-1" aria-current={i === at ? "step" : undefined}>
          <div className="h-1 overflow-hidden rounded-full bg-maroon-ink/15">
            <div className={`h-full rounded-full origin-left transition-transform duration-300 ease-out ${noSale && i === 2 ? "bg-maroon-ink/50" : "bg-maroon-ink"} ${i <= at ? "scale-x-100" : "scale-x-0"}`} />
          </div>
          <p className={`mt-1.5 text-[11px] ${i === at ? "font-semibold text-maroon-ink" : "text-maroon-soft/80"}`}>
            {i === 2 && noSale ? "Closed · no sale" : p}
          </p>
        </li>
      ))}
    </ol>
  );
}

const EXPLAIN = {
  NONE: "Waiting for the auction house to open bidding on this lot.",
  BIDDING: "Bids are sealed. The chain stores only a hash of each bid, never the amount.",
  REVEAL: "The auction house lowers the price step by step. The first sealed bid that meets it wins, at its own amount.",
  CLOSED: "Only the winner and the winning price are public. Losing bids stay sealed forever.",
  NO_SALE: "No sealed bid met the reserve. Nothing was sold and no bid was revealed.",
};

function Money({ name, value, set }: { name: string; value: number; set: (n: number) => void }) {
  return (
  <div>
    <label className="label" htmlFor={name}>{name}</label>
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-sm text-muted">LKR</span>
      <input id={name} className="input num pr-14 pl-12" type="number" min={1} inputMode="numeric" value={value} onChange={(e) => set(+e.target.value)} />
      <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-sm text-muted">/kg</span>
    </div>
  </div>
);
}

export default function AuctionPage() {
  const { party } = useParty();
  const { lots, reload } = useLots();
  const candidates = lots?.filter((l) => l.stage === "Brokered" || l.stage === "Sold") ?? [];
  const [selected, setSelected] = useState("");
  const lot = candidates.find((l) => l.lotName === selected) ?? candidates[0];

  const [auction, setAuction] = useState<AuctionState | null>(null);
  const [reserve, setReserve] = useState(1000);
  const [bid, setBid] = useState(1200);
  const [start, setStart] = useState(2000);
  const [step, setStep] = useState(100);
  const [manual, setManual] = useState({ winner: "", price: 1450, ref: `${new Date().toISOString().slice(0, 10)}-1` });
  const gate = useWriteGate("auctioneer");
  const chain = isChainMode();
  const noMidnight = chain && !auctionConnected();
  const midnight = chain && midnightEnabled() && auctionConnected(); // real auctions through the bidder service
  const [busy, setBusy] = useState(false);

  const lotName = lot?.lotName;
  const refresh = () => {
    if (lotName) getSource().getAuction(lotName).then((a) => setAuction(a ? { ...a } : null), () => setAuction(null));
  };
  useEffect(() => {
    if (!lotName) return;
    getSource().getAuction(lotName).then((a) => setAuction(a ? { ...a } : null), () => setAuction(null));
  }, [lotName]);

  /** `slow`: a Midnight step (about a minute), so keep a progress toast up until it lands. */
  async function run<T>(label: string | ((r: T) => string), fn: () => Promise<T>, slow = false) {
    setBusy(true);
    const id = slow && midnight ? toast.loading(MIDNIGHT_WAIT) : undefined;
    try {
      const r = await fn();
      toast.success(typeof label === "function" ? label(r) : label, { id });
      refresh();
      reload();
    } catch (err) {
      toast.error((err as Error).message, { id });
    } finally {
      setBusy(false);
    }
  }

  const src = getSource();
  const isAuctioneer = party.role === "auctioneer";
  const noSale = auction?.phase === "CLOSED" && !auction.winner;
  const explain = !auction ? EXPLAIN.NONE : noSale ? EXPLAIN.NO_SALE : EXPLAIN[auction.phase];

  return (
    <div className="wrap space-y-8 py-8 sm:py-12">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="display text-[clamp(2.2rem,5vw,3.75rem)]">Sealed-bid auction</h1>
          <p className="lede mt-4">
            Runs on Midnight. Buyers bid without seeing each other. A zero-knowledge proof checks every bid is above the reserve, and when
            it closes only the winner and the winning price are revealed.
          </p>
        </div>
        {candidates.length > 0 && (
          <div className="w-full sm:w-72">
            <label className="label" htmlFor="lot">Lot</label>
            <select id="lot" className="input" value={lot?.lotName} onChange={(e) => setSelected(e.target.value)}>
              {candidates.map((l) => (
                <option key={l.lotName} value={l.lotName}>
                  {lotCode(l.lotName)} · {l.region} · {l.grade} · {l.weightKg.toLocaleString()} kg ({l.stage})
                </option>
              ))}
            </select>
          </div>
        )}
      </header>

      {candidates.length === 0 ? (
        <div className="panel-quiet text-center">
          <GavelIcon className="mx-auto h-6 w-6 text-muted" />
          <p className="mt-2 font-medium">No lots ready for auction</p>
          <p className="mt-1 text-sm text-muted">A lot comes here once the broker has signed it (stage Brokered).</p>
          <Link href="/checkpoint" className="btn-ghost mt-4">Go to checkpoints</Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.3fr_1fr] lg:items-start">
            {/* ---------- public ledger: what anyone can see ---------- */}
            <section className="cover relative overflow-hidden rounded-doc p-6 sm:p-8 lg:col-start-1 lg:row-start-1" style={{ boxShadow: "var(--shadow-lift)" }} aria-label="Public state">
              <div className="flex items-center justify-between gap-3">
                <p className="field inline-flex items-center gap-1.5 text-maroon-soft"><EyeIcon className="h-3.5 w-3.5" /> What the world sees</p>
                {lot && <span className="text-xs text-maroon-soft">{lot.region} · {lot.grade}</span>}
              </div>

              <div className="mt-5">
                <PhaseSteps auction={auction} />
              </div>

              <div className="mt-8 min-h-[7.5rem]" aria-live="polite">
                {!auction && (
                  <>
                    <p className="text-sm text-maroon-soft">Status</p>
                    <p className="headline mt-1 text-3xl text-maroon-ink">Not open yet</p>
                  </>
                )}
                {auction?.phase === "BIDDING" && (
                  <>
                    <p className="text-sm text-maroon-soft">Sealed bids so far</p>
                    <p className="num mt-1 font-mono text-5xl font-semibold text-[#8fe0b3]"><NumberFlow value={auction.bidCount} /></p>
                    <p className="num mt-2 text-sm text-maroon-soft">Reserve {lkr(auction.reservePriceLkr)}</p>
                  </>
                )}
                {auction?.phase === "REVEAL" && (
                  <>
                    <p className="text-sm text-maroon-soft">Current price</p>
                    <p className="num mt-1 font-mono text-[clamp(2rem,4.5vw,3.1rem)] font-semibold tracking-tight text-[#8fe0b3]">
                      <NumberFlow value={auction.thresholdLkr} prefix="LKR " format={{ useGrouping: true }} trend={-1} />
                      <span className="ml-1 font-sans text-lg font-normal text-maroon-soft">/kg</span>
                    </p>
                    <p className="num mt-2 text-sm text-maroon-soft">Reserve {lkr(auction.reservePriceLkr)} · {auction.bidCount} sealed bids</p>
                  </>
                )}
                {auction?.phase === "CLOSED" && auction.winner && (
                  <div className="enter">
                    <p className="inline-flex items-center gap-1.5 text-sm text-maroon-soft"><CheckIcon className="h-3.5 w-3.5" /> Winner</p>
                    <p className="mt-1 text-lg font-medium text-maroon-ink">{bidderLabel(auction.winner)}</p>
                    <p className="num mt-1 font-mono text-[clamp(2rem,4.5vw,3.1rem)] font-semibold tracking-tight text-[#8fe0b3]">
                      <NumberFlow value={auction.winningPriceLkr ?? 0} prefix="LKR " format={{ useGrouping: true }} />
                      <span className="ml-1 font-sans text-lg font-normal text-maroon-soft">/kg</span>
                    </p>
                  </div>
                )}
                {noSale && (
                  <>
                    <p className="text-sm text-maroon-soft">Result</p>
                    <p className="headline mt-1 text-3xl text-maroon-ink">No sale</p>
                    <p className="num mt-2 text-sm text-maroon-soft">Reserve {lkr(auction!.reservePriceLkr)} was not met</p>
                  </>
                )}
              </div>

              <p className="mt-6 border-t border-maroon-ink/15 pt-4 text-sm text-maroon-soft">{explain}</p>

              {auction && auction.commitments.length > 0 && (
                <div className="mt-5">
                  <p className="field text-maroon-soft">Sealed bids on chain</p>
                  <ul className="mt-2 space-y-1.5">
                    {auction.commitments.map((c, i) => (
                      <li key={c.bidder} className="tint enter flex items-center gap-2.5 rounded-ctl px-3 py-2.5 font-mono text-xs">
                        <LockIcon className="h-3.5 w-3.5 shrink-0 text-maroon-soft" />
                        <span className="shrink-0 text-maroon-soft">#{i + 1}</span>
                        <span className="min-w-0 flex-1 truncate text-maroon-ink/85">{c.commitment}</span>
                        <span className="shrink-0 text-maroon-soft">amount hidden</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

          {/* ---------- actions for the current role ---------- */}
          <section className="panel h-fit space-y-5 lg:sticky lg:top-24 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <div className="flex items-center justify-between gap-3">
              <p className="headline text-lg">{party.name}</p>
              {lot && <StageBadge stage={lot.stage} />}
            </div>

            {isAuctioneer && !noMidnight && lot?.stage === "Brokered" && (!auction || auction.phase === "CLOSED") && !(auction?.winner) && (
              <div className="space-y-3">
                <Money name="Reserve price" value={reserve} set={setReserve} />
                <button className="btn w-full py-3" disabled={busy}
                  onClick={() => run("Auction opened on Midnight.", () => src.openAuction(party, lot.lotName, reserve), true)}>
                  <GavelIcon /> {busy && midnight ? "Opening on Midnight…" : "Open auction"}
                </button>
                <p className="text-xs text-muted">Bids below the reserve are refused by a zero-knowledge proof, without revealing them.</p>
              </div>
            )}

            {!isAuctioneer && auction?.phase === "BIDDING" && (
              <div className="space-y-3">
                <Money name="Your sealed bid" value={bid} set={setBid} />
                <button className="btn w-full py-3" disabled={busy}
                  onClick={() => run("Bid sealed. Only its hash is public.", () => src.placeBid(party, lot!.lotName, bid), true)}>
                  <LockIcon /> {busy ? "Generating proof…" : "Place sealed bid"}
                </button>
                <p className="flex gap-2 text-xs text-muted">
                  <ShieldIcon className="h-4 w-4 shrink-0 text-maroon" />
                  {midnight
                    ? "Demo setup: the auction house's bidder service seals and proves this bid for you, so the service sees the amount. Midnight stores only a hash and a proof that it is above the reserve."
                    : "Your amount stays on this device. The chain stores a hash and a proof that it is above the reserve."}
                </p>
              </div>
            )}

            {isAuctioneer && auction?.phase === "BIDDING" && (
              <div className="space-y-3">
                <Money name="Start the reveal at" value={start} set={setStart} />
                <button className="btn w-full py-3" disabled={busy || auction.bidCount === 0}
                  onClick={() => run("Bidding closed. Reveal started.", () => src.startReveal(party, lot!.lotName, start), true)}>
                  {busy && midnight ? "Starting the reveal…" : "Close bidding and start reveal"}
                </button>
                {auction.bidCount === 0 && <p className="text-xs text-muted">Waiting for at least one sealed bid.</p>}
              </div>
            )}

            {isAuctioneer && auction?.phase === "REVEAL" && (
              <div className="space-y-3">
                <Money name="Lower the price by" value={step} set={setStep} />
                <button className="btn w-full py-3" disabled={busy}
                  onClick={() => run((a: AuctionState) => a.phase !== "CLOSED" ? "Price lowered." : a.winner ? `Auction closed. ${bidderLabel(a.winner)} wins.` : "Auction closed with no sale.",
                    () => src.lowerThreshold(party, lot!.lotName, step), true)}>
                  {busy && midnight ? "Lowering on Midnight…" : "Lower price"}
                </button>
                <p className="text-xs text-muted">
                  The first bidder whose sealed bid meets the price proves it and wins. No one else reveals anything.
                </p>
              </div>
            )}

            {isAuctioneer && auction?.phase === "CLOSED" && auction.winner && lot?.stage === "Brokered" && (
              <div className="space-y-2">
                <button className="btn w-full py-3"
                  onClick={() =>
                    run("Sold checkpoint written to the Cardano passport.", async () => {
                      const sale = saleFromAuction(auction, lot); // refuses anything that is not a finished sale of THIS lot
                      return src.advanceLot(party, lot.lotName,
                        `Sealed-bid auction closed. Winner ${bidderLabel(auction.winner!)} at ${lkr(auction.winningPriceLkr!)}`,
                        sale, { saleSource: "midnight" });
                    })
                  } disabled={busy || !gate.ready}>
                  Write result to Cardano passport <ArrowRightIcon />
                </button>
                {!gate.ready && <p className="text-xs text-muted">{gate.reason}</p>}
              </div>
            )}

            {noMidnight && isAuctioneer && lot?.stage === "Brokered" && (
              <div className="notice notice-warn space-y-3">
                <div>
                  <p className="font-medium">Midnight is not connected: record the sale by hand (demo)</p>
                  <p className="mt-1 text-xs">
                    Typed by hand and not verified against Midnight. It is written to the passport with the label{" "}
                    <span className="mono">{MANUAL_PREFIX}</span> in the auction id, so nobody can mistake it for an auction result.
                  </p>
                </div>
                <div>
                  <label className="label text-warn" htmlFor="mw">Winner</label>
                  <input id="mw" className="input" maxLength={64} value={manual.winner} placeholder="e.g. buyer-7" onChange={(e) => setManual({ ...manual, winner: e.target.value })} />
                </div>
                <Money name="Price" value={manual.price} set={(price) => setManual({ ...manual, price })} />
                <div>
                  <label className="label text-warn" htmlFor="mr">Reference</label>
                  <input id="mr" className="input" maxLength={52} value={manual.ref} onChange={(e) => setManual({ ...manual, ref: e.target.value })} />
                </div>
                <button className="btn w-full py-3" disabled={busy || !gate.ready}
                  onClick={() =>
                    run("Demo sale recorded on the Cardano passport.", async () => {
                      let sale;
                      try { sale = manualSale({ winner: manual.winner, priceLkr: manual.price, auctionId: manual.ref }); }
                      catch (e) { throw e instanceof HandoffError ? new Error(`Cannot record this sale: ${e.reasons.join("; ")}.`) : e; }
                      return src.advanceLot(party, lot.lotName, `Demo sale (entered by hand): ${sale.winner} at ${lkr(sale.priceLkr)}`, sale, { saleSource: "demo-manual" });
                    })
                  }>
                  Record demo sale with my wallet
                </button>
                {!gate.ready && <p className="text-xs">{gate.reason}</p>}
              </div>
            )}

            {lot?.stage === "Sold" && (
              <div className="notice notice-ok flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2"><CheckIcon /> Recorded on the passport.</span>
                <Link className="inline-flex items-center gap-1 font-medium underline underline-offset-2" href={`/lot/${lot.lotName}`}>
                  View lot <ArrowRightIcon className="h-3.5 w-3.5" />
                </Link>
              </div>
            )}

            {!isAuctioneer && auction?.phase !== "BIDDING" && lot?.stage === "Brokered" && (
              <p className="text-sm text-muted">
                {auction ? "Bidding is closed." : "Waiting for the auction house to open this auction."}{" "}
                {!chain && "Switch “Acting as” to Demo Auction House to run it."}
              </p>
            )}

            {isAuctioneer && auction?.phase === "BIDDING" && (
              <p className="border-t border-line pt-4 text-xs text-muted">
                {midnight
                  ? "To bid, switch “Viewing as” to another role (disconnect the wallet first if it is locked). The demo bidder service places the sealed bid for that role."
                  : chain ? "Bidders place their sealed bids from their own accounts." : "To bid, switch “Acting as” to Bidder A or Bidder B (demo)."}
              </p>
            )}
          </section>

            {/* ---------- the privacy promise, in one glance ---------- */}
            <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-start-1 lg:row-start-2">
              <div className="panel-quiet p-4">
                <p className="field inline-flex items-center gap-1.5"><EyeIcon className="h-3.5 w-3.5" /> Public</p>
                <ul className="mt-2 space-y-1 text-sm">
                  <li>That a bid was placed (a hash)</li>
                  <li>The reserve and the falling price</li>
                  <li>The winner and the winning price</li>
                </ul>
              </div>
              <div className="panel-quiet p-4">
                <p className="field inline-flex items-center gap-1.5"><LockIcon className="h-3.5 w-3.5" /> Never revealed</p>
                <ul className="mt-2 space-y-1 text-sm">
                  <li>Any bid amount while bidding</li>
                  <li>Every losing bid, forever</li>
                  <li>Who bid what, to competitors</li>
                </ul>
              </div>
            </section>
        </div>
      )}
    </div>
  );
}
