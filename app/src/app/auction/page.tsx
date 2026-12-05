"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getSource, isChainMode } from "@/lib/data";
import { auctionConnected } from "@/lib/data/auction";
import { HandoffError, MANUAL_PREFIX, manualSale, saleFromAuction } from "@/lib/cardano/saleHandoff";
import { nameOf } from "@/lib/data/mock";
import type { AuctionState } from "@/lib/types";
import { useLots } from "@/lib/useLots";
import { useParty, useWriteGate } from "@/lib/useParty";

const lkr = (n: number) => `LKR ${n.toLocaleString()}/kg`;

/** "Bidder B (demo) · 718dd4…" for a Midnight key with a known name, a short key alone, or the demo name. */
function bidderLabel(id: string) {
  const name = nameOf(id);
  const short = /^[0-9a-f]{64}$/i.test(id) ? `${id.slice(0, 6)}…` : null;
  if (!short) return name;
  return name === id ? short : `${name} · ${short}`;
}

const PHASES = ["Bidding", "Reveal", "Closed"] as const;

function PhaseSteps({ auction }: { auction: AuctionState }) {
  const at = auction.phase === "BIDDING" ? 0 : auction.phase === "REVEAL" ? 1 : 2;
  const noSale = auction.phase === "CLOSED" && !auction.winner;
  const explain = {
    BIDDING: "Bids are sealed. The chain stores only a hash of each bid, never the amount.",
    REVEAL: "The auctioneer lowers the price step by step. The first sealed bid that meets it wins.",
    CLOSED: noSale
      ? "No sealed bid met the reserve. Nothing was sold and no bid was revealed."
      : "Only the winner and the winning price are public. Losing bids stay sealed.",
  }[auction.phase];
  return (
    <div className="space-y-2">
      <ol className="flex gap-1" aria-label={`Auction phase: ${PHASES[at]}${noSale ? ", no sale" : ""}`}>
        {PHASES.map((p, i) => (
          <li key={p} className="flex-1" aria-current={i === at ? "step" : undefined}>
            <div className={`h-1.5 rounded-full ${i <= at ? (noSale && i === 2 ? "bg-muted" : "bg-leaf") : "bg-line"}`} />
            <p className={`mt-1 text-xs ${i === at ? "font-medium text-ink" : "text-muted"}`}>
              {i === 2 && noSale ? "Closed · no sale" : p}
            </p>
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted">{explain}</p>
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
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const lotName = lot?.lotName;
  const refresh = () => {
    if (lotName) getSource().getAuction(lotName).then((a) => setAuction(a ? { ...a } : null));
  };
  useEffect(() => {
    if (!lotName) return;
    getSource().getAuction(lotName).then((a) => setAuction(a ? { ...a } : null));
  }, [lotName]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: label });
      refresh();
      reload();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const src = getSource();
  const isAuctioneer = party.role === "auctioneer";

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-serif text-2xl font-semibold text-leaf">Sealed-bid auction</h1>
        <p className="max-w-2xl text-sm text-muted">
          Runs on Midnight. Bids are stored as hashes, and a zero-knowledge proof checks each one is above the
          reserve. When the auction closes, only the winner and the winning price are revealed.
        </p>
      </div>

      {candidates.length === 0 ? (
        <p className="card text-sm text-muted">No lots ready for auction. Move a lot to <b>Brokered</b> first.</p>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[1.2fr_1fr]">
          {/* ---------- public state ---------- */}
          <section className="card space-y-4">
            <div>
              <label className="label">Lot</label>
              <select className="input" value={lot?.lotName} onChange={(e) => setSelected(e.target.value)}>
                {candidates.map((l) => (
                  <option key={l.lotName} value={l.lotName}>
                    {l.region} · {l.grade} · {l.weightKg} kg ({l.stage})
                  </option>
                ))}
              </select>
            </div>

            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Public state (what anyone sees)</h2>
            {!auction ? (
              <p className="text-sm text-muted">No auction opened for this lot yet.</p>
            ) : (
              <>
                <PhaseSteps auction={auction} />
                {auction.phase === "REVEAL" && (
                  <div className="rounded-lg bg-cream px-3 py-2">
                    <p className="label">Current price</p>
                    <p className="font-serif text-2xl font-semibold tabular-nums text-leaf">{lkr(auction.thresholdLkr)}</p>
                  </div>
                )}
                {auction.phase === "CLOSED" && auction.winner && (
                  <div className="notice notice-ok enter">
                    <p className="label text-leaf">Winner</p>
                    <p className="font-medium">{bidderLabel(auction.winner)}</p>
                    <p className="mt-1 font-serif text-2xl font-semibold tabular-nums">
                      {auction.winningPriceLkr ? lkr(auction.winningPriceLkr) : "–"}
                    </p>
                  </div>
                )}
                <dl className="grid grid-cols-2 gap-y-2 text-sm">
                  <dt className="text-muted">Reserve</dt>
                  <dd className="tabular-nums">{lkr(auction.reservePriceLkr)}</dd>
                  <dt className="text-muted">Sealed bids</dt>
                  <dd className="tabular-nums">{auction.bidCount}</dd>
                </dl>
              </>
            )}
            {auction && auction.commitments.length > 0 && (
              <div>
                <p className="label">Sealed bids on chain (proof)</p>
                <ul className="space-y-1">
                  {auction.commitments.map((c, i) => (
                    <li key={c.bidder} className="mono flex gap-2 rounded bg-cream px-2 py-1 text-muted">
                      <span className="shrink-0">#{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{c.commitment}</span>
                      <span className="shrink-0 text-ink">amount hidden</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* ---------- actions for current role ---------- */}
          <section className="card space-y-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
              Actions for {party.name}
            </h2>

            {isAuctioneer && !noMidnight && lot?.stage === "Brokered" && (!auction || auction.phase === "CLOSED") && !(auction?.winner) && (
              <div className="space-y-2">
                <label className="label">Reserve price (LKR/kg)</label>
                <input className="input" type="number" value={reserve} onChange={(e) => setReserve(+e.target.value)} />
                <button className="btn w-full" disabled={busy}
                  onClick={() => run("Auction opened on Midnight.", () => src.openAuction(party, lot.lotName, reserve))}>
                  Open auction
                </button>
              </div>
            )}

            {!isAuctioneer && auction?.phase === "BIDDING" && (
              <div className="space-y-2">
                <label className="label">Your sealed bid (LKR/kg)</label>
                <input className="input" type="number" value={bid} onChange={(e) => setBid(+e.target.value)} />
                <button className="btn w-full" disabled={busy}
                  onClick={() => run("Bid sealed. Only its hash is public.", () => src.placeBid(party, lot!.lotName, bid))}>
                  {busy ? "Generating proof…" : "Place sealed bid"}
                </button>
                <p className="text-xs text-muted">Your amount stays on this device. The chain stores a hash and a proof.</p>
              </div>
            )}

            {isAuctioneer && auction?.phase === "BIDDING" && (
              <div className="space-y-2">
                <label className="label">Start reveal at (LKR/kg)</label>
                <input className="input" type="number" value={start} onChange={(e) => setStart(+e.target.value)} />
                <button className="btn w-full" disabled={busy || auction.bidCount === 0}
                  onClick={() => run("Bidding closed. Reveal started.", () => src.startReveal(party, lot!.lotName, start))}>
                  Close bidding & start reveal
                </button>
              </div>
            )}

            {isAuctioneer && auction?.phase === "REVEAL" && (
              <div className="space-y-2">
                <label className="label">Lower threshold by (LKR/kg)</label>
                <input className="input" type="number" value={step} onChange={(e) => setStep(+e.target.value)} />
                <button className="btn w-full" disabled={busy}
                  onClick={() => run("Threshold lowered.", () => src.lowerThreshold(party, lot!.lotName, step))}>
                  Lower threshold
                </button>
                <p className="text-xs text-muted">
                  The first bidder whose sealed bid meets the threshold proves it and wins. No one else reveals anything.
                </p>
              </div>
            )}

            {isAuctioneer && auction?.phase === "CLOSED" && auction.winner && lot?.stage === "Brokered" && (
              <button className="btn w-full"
                onClick={() =>
                  run("Sold checkpoint written to the Cardano passport.", async () => {
                    const sale = saleFromAuction(auction, lot); // refuses anything that is not a finished sale of THIS lot
                    return src.advanceLot(party, lot.lotName,
                      `Sealed-bid auction closed. Winner ${nameOf(auction.winner!)} at ${lkr(auction.winningPriceLkr!)}`,
                      sale, { saleSource: "midnight" });
                  })
                } disabled={busy || !gate.ready}>
                Write result to Cardano passport
              </button>
            )}

            {noMidnight && isAuctioneer && lot?.stage === "Brokered" && (
              <div className="notice notice-warn space-y-2">
                <p className="font-medium">Midnight is not connected: record the sale by hand (demo)</p>
                <p className="text-xs">
                  Typed by hand and not verified against Midnight. It is written to the passport with the label{" "}
                  <span className="mono">{MANUAL_PREFIX}</span> in the auction id, so nobody can mistake it for an auction result.
                </p>
                <label className="label">Winner</label>
                <input className="input" value={manual.winner} placeholder="e.g. buyer-7" onChange={(e) => setManual({ ...manual, winner: e.target.value })} />
                <label className="label">Price (LKR/kg)</label>
                <input className="input" type="number" min={1} value={manual.price} onChange={(e) => setManual({ ...manual, price: +e.target.value })} />
                <label className="label">Reference</label>
                <input className="input" value={manual.ref} onChange={(e) => setManual({ ...manual, ref: e.target.value })} />
                <button className="btn w-full" disabled={busy || !gate.ready}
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
              <p className="text-sm text-leaf">
                Recorded on the passport. <Link className="underline" href={`/lot/${lot.lotName}`}>View lot →</Link>
              </p>
            )}

            {!isAuctioneer && auction?.phase !== "BIDDING" && lot?.stage === "Brokered" && (
              <p className="text-sm text-muted">
                {auction ? "Bidding is closed." : "Waiting for the auctioneer to open this auction."} Switch “Acting as” to
                Demo Auction House to run it.
              </p>
            )}

            {msg && <p role="status" className={`notice enter ${msg.ok ? "notice-ok" : "notice-danger"}`}>{msg.text}</p>}
          </section>
        </div>
      )}
    </div>
  );
}
