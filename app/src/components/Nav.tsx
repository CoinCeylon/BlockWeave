"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isChainMode } from "@/lib/data";
import { midnightEnabled } from "@/lib/data/midnight";
import { useParty } from "@/lib/useParty";
import { useWallet } from "@/lib/useWallet";
import { WalletIcon } from "./Icons";
import { Rosette } from "./Security";

const LINKS = [
  { href: "/", label: "Lots" },
  { href: "/estate", label: "Estate" },
  { href: "/checkpoint", label: "Checkpoint" },
  { href: "/auction", label: "Auction" },
];

export function Nav() {
  const path = usePathname();
  const { party, parties, setPartyId, chainError, locked, writable, writeError } = useParty();
  const { installed, connected, busy, error, connect, disconnect, refresh } = useWallet();
  const chain = isChainMode();
  const midnight = chain && midnightEnabled();
  const active = (href: string) => (href === "/" ? path === "/" || path.startsWith("/lot/") : path.startsWith(href));

  const status = chainError
    ? { tone: "danger", text: chainError }
    : error
      ? { tone: "danger", text: `Wallet: ${error}` }
      : !writable
        ? { tone: "warn", text: `Live chain data · read only${writeError ? ` (${writeError})` : ""}` }
        : connected
          ? { tone: "ok", text: "Live chain data · your wallet signs each step" }
          : { tone: "ok", text: "Live chain data · connect a registered wallet to record steps" };

  return (
    <header className="sticky top-0 z-40 border-b border-rule bg-paper/95 backdrop-blur-sm">
      <div className="wrap flex flex-wrap items-center gap-x-8 gap-y-1 py-2.5 sm:gap-y-2 sm:py-3">
        <Link href="/" className="flex items-center gap-2.5" aria-label="TeaTrail home">
          <Rosette className="h-8 w-8 sm:h-10 sm:w-10" layers={[{ R: 140, r: 54, d: 84, stroke: "var(--maroon)", width: 0.6, opacity: 0.9 }, { R: 120, r: 45, d: 30, stroke: "var(--copper)", width: 0.6, opacity: 0.9 }]} />
          <span className="text-[15px] font-bold uppercase tracking-[0.14em] text-maroon sm:text-[17px]" style={{ fontStretch: "125%" }}>TeaTrail</span>
        </Link>

        <nav className="order-last -mx-1 flex w-full gap-1 overflow-x-auto overflow-y-hidden sm:order-none sm:mx-0 sm:w-auto" aria-label="Main">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={active(l.href) ? "page" : undefined}
              className={`relative shrink-0 px-3 py-2 text-sm font-medium transition-colors duration-150 ${active(l.href) ? "text-maroon" : "text-ink-2 hover:text-ink"}`}
            >
              {l.label}
              <span className={`absolute inset-x-3 bottom-0 h-[2px] bg-maroon transition-transform duration-200 ease-out ${active(l.href) ? "scale-x-100" : "scale-x-0"}`} aria-hidden />
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
          <span
            className={`hidden rounded-doc border px-2 py-1 text-[10.5px] font-semibold uppercase lg:inline-block ${chain ? "border-ok/30 text-ok" : "border-serial/40 text-serial"}`}
            style={{ letterSpacing: "0.1em" }}
            title={chain ? (midnight ? "Real lots on the Cardano Preprod test network; sealed-bid auctions on the Midnight Preview test network." : "Reading real lots from the Cardano Preprod test network.") : "Fake data stored in this browser. Nothing here is on a blockchain."}
          >
            {chain ? (midnight ? "Cardano Preprod · Midnight Preview" : "Cardano Preprod") : "Specimen data"}
          </span>

          {chain && (
            <div className="flex items-center gap-2 text-xs">
              {connected ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-doc border border-rule-2 bg-sheet px-2.5 py-1.5 font-medium">
                    <WalletIcon className="h-3.5 w-3.5 text-maroon" />
                    {connected.name} · {connected.role ? party.name : "not a registered role"}
                  </span>
                  <button className="btn-quiet text-xs" onClick={disconnect}>Disconnect</button>
                </>
              ) : installed.length === 0 ? (
                <span className="text-muted">
                  No Cardano wallet found.{" "}
                  <button className="underline hover:text-ink" onClick={refresh}>Check again</button>
                </span>
              ) : (
                installed.map((w) => (
                  <button key={w.id} className="btn px-3 py-1.5 text-xs" disabled={busy || !writable} onClick={() => connect(w.id)}>
                    <WalletIcon className="h-3.5 w-3.5" />
                    {busy ? "Connecting…" : `Connect ${w.name}`}
                  </button>
                ))
              )}
            </div>
          )}

          <label className="flex min-w-0 items-center gap-2 text-xs text-muted">
            <span className="hidden whitespace-nowrap md:inline">{locked ? "Signed in as" : chain ? "Viewing as" : "Acting as"}</span>
            <span className="relative flex min-w-0 items-center">
              <span className="pointer-events-none absolute left-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-maroon text-[10px] font-bold text-maroon-ink" aria-hidden>
                {party.name.slice(0, 1)}
              </span>
              <select
                className="input max-w-[10.5rem] min-w-0 truncate py-1.5 pr-7 pl-9 text-xs sm:max-w-[16rem]"
                value={party.id}
                disabled={locked}
                onChange={(e) => setPartyId(e.target.value)}
                aria-label={locked ? "Signed in as" : chain ? "Viewing as" : "Acting as"}
                title={chain ? (locked ? "Your wallet decides this." : "Registered role keys on Cardano Preprod. Connect a wallet to sign as one of them.") : "Pick who you are in the demo."}
              >
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </span>
          </label>
        </div>
      </div>

      {chain && (
        <div
          className={`px-4 py-1.5 text-center text-xs ${
            status.tone === "danger" ? "bg-danger-soft text-danger" : status.tone === "warn" ? "bg-warn-soft text-warn" : "bg-ok-soft text-ok"
          }`}
          role="status"
        >
          <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${status.tone === "danger" ? "bg-danger" : status.tone === "warn" ? "bg-warn" : "pulse-dot bg-ok"}`} />
          Cardano Preprod · {status.text}
        </div>
      )}
    </header>
  );
}
