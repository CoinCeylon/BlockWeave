"use client";

// Public scan page: what a buyer in Europe sees after scanning the QR code.
// On chain: reads the NFT's tx history + inline datums via Blockfrost.

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { StageBadge, StageBar, Timeline } from "@/components/Journey";
import { getSource } from "@/lib/data";
import { isManualSale, MANUAL_PREFIX } from "@/lib/cardano/saleHandoff";
import type { LotWithHistory } from "@/lib/types";

export default function LotPage() {
  const { id } = useParams<{ id: string }>();
  const [lot, setLot] = useState<LotWithHistory | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const url = window.location.href;

  useEffect(() => {
    getSource().getLot(id).then(
      (l) => { setError(null); setLot(l); },
      (e) => setError((e as Error).message),
    );
  }, [id, attempt]);

  if (error && lot === undefined)
    return (
      <div className="notice notice-danger enter space-y-2">
        <p><b>Could not read this passport.</b> {error}</p>
        <button className="btn-ghost" onClick={() => { setError(null); setAttempt((n) => n + 1); }}>Try again</button>
      </div>
    );
  if (lot === undefined) return <p className="text-sm text-muted" role="status">Reading passport…</p>;
  if (lot === null) return <p className="card text-sm">No passport found for this lot ID. Check the link or scan the QR code again.</p>;

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-[1fr_260px]">
      <div className="space-y-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gold">Verified Ceylon Tea · Lot passport</p>
          <h1 className="mt-1 font-serif text-3xl font-semibold text-leaf">
            {lot.region} {lot.grade}
          </h1>
          <p className="text-muted">
            {lot.estateName} · {lot.weightKg} kg · harvested {new Date(lot.harvestDate).toLocaleDateString(undefined, { dateStyle: "medium" })}
          </p>
        </div>
        {(lot as LotWithHistory & { chain?: { historyOk: boolean; problems: string[] } }).chain?.historyOk === false && (
          <div className="notice notice-danger" role="alert">
            <b>This lot&apos;s on-chain history did not check out.</b>{" "}
            {(lot as LotWithHistory & { chain: { problems: string[] } }).chain.problems.join(" ")}
          </div>
        )}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm">
            Current stage <StageBadge stage={lot.stage} />
          </div>
          <StageBar stage={lot.stage} />
        </div>
        {lot.sale && isManualSale(lot.sale) && (
          <div className="notice notice-warn">
            <b>Demo sale, entered by hand.</b> Recorded at LKR {lot.sale.priceLkr.toLocaleString()}/kg to {lot.sale.winner} (reference{" "}
            {lot.sale.auctionId.slice(MANUAL_PREFIX.length)}). This is not the result of a sealed-bid auction.
          </div>
        )}
        {lot.sale && !isManualSale(lot.sale) && (
          <div className="notice notice-ok">
            Sold by sealed-bid auction <b>{lot.sale.auctionId}</b> at LKR {lot.sale.priceLkr.toLocaleString()}/kg.
            Losing bids were never revealed.
          </div>
        )}
        <section className="card">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-muted">Journey</h2>
          <Timeline history={lot.history} />
        </section>
      </div>

      <aside className="space-y-4">
        <div className="card flex flex-col items-center gap-3">
          {url && <QRCodeSVG value={url} size={180} fgColor="#1f4d3a" bgColor="#fffdf8" />}
          <p className="text-center text-xs text-muted">Print this on the pack. Anyone can scan it to see this page.</p>
        </div>
        <div className="card space-y-2">
          <p className="label">Lot NFT</p>
          <p className="mono">{lot.lotName}</p>
          <p className="text-xs text-muted">
            Every step above is a signed Cardano transaction. No one, including us, can change it.
          </p>
        </div>
      </aside>
    </div>
  );
}
