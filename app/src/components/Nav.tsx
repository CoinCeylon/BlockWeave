"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isChainMode } from "@/lib/data";
import { useParty } from "@/lib/useParty";
import { useWallet } from "@/lib/useWallet";
import { LeafIcon, WalletIcon } from "./Icons";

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
    // translucent material: content scrolls underneath the bar instead of the bar eating a fixed strip
    <header className="sticky top-0 z-40 border-b border-line/80 bg-paper/80 backdrop-blur-xl backdrop-saturate-150 supports-[not(backdrop-filter:blur(1px))]:bg-paper">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2" aria-label="TeaTrail home">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-leaf text-white shadow-sm">
            <LeafIcon className="h-[18px] w-[18px]" />
          </span>
          <span className="font-display text-xl font-semibold tracking-tight text-leaf">TeaTrail</span>
        </Link>

        <span
          className={`hidden rounded-full px-2 py-0.5 text-[11px] font-medium sm:inline-flex sm:items-center sm:gap-1.5 ${chain ? "bg-leaf-soft text-leaf-deep" : "bg-gold-soft text-gold"}`}
          title={chain ? "Reading real lots from the Cardano Preprod test network." : "Fake data stored in this browser. Nothing here is on a blockchain."}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${chain ? "bg-leaf" : "bg-gold"}`} />
          {chain ? "Cardano Preprod" : "Demo data"}
        </span>

        <nav className="order-last -mx-1 flex w-full gap-1 overflow-x-auto sm:order-none sm:mx-0 sm:w-auto" aria-label="Main">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={active(l.href) ? "page" : undefined}
              className={`shrink-0 rounded-lg px-3 py-1.5 text-sm transition-colors duration-150 ${
                active(l.href) ? "bg-leaf-soft font-medium text-leaf-deep" : "text-muted hover:bg-ink/[0.04] hover:text-ink"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex min-w-0 items-center gap-3">
          {chain && (
            <div className="flex items-center gap-2 text-xs">
              {connected ? (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-leaf-soft px-2.5 py-1 font-medium text-leaf-deep">
                    <WalletIcon className="h-3.5 w-3.5" />
                    {connected.name} · {connected.role ? party.name : "not a registered role"}
                  </span>
                  <button className="btn-quiet text-xs" onClick={disconnect}>Disconnect</button>
                </>
              ) : installed.length === 0 ? (
                <span className="text-muted">
                  No Cardano wallet found.{" "}
                  <button className="underline underline-offset-2 hover:text-ink" onClick={refresh}>Check again</button>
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
              <span className="pointer-events-none absolute left-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-leaf text-[10px] font-semibold text-white" aria-hidden>
                {party.name.slice(0, 1)}
              </span>
              <select
                className="input max-w-[13rem] min-w-0 truncate rounded-full py-1.5 pr-8 pl-9 text-xs sm:max-w-[16rem]"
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
          className={`border-t px-4 py-1.5 text-center text-xs ${
            status.tone === "danger" ? "border-danger-line bg-danger-soft text-danger" : status.tone === "warn" ? "border-warn-line bg-warn-soft text-warn" : "border-line bg-leaf-soft/60 text-leaf-deep"
          }`}
          role="status"
        >
          <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle ${status.tone === "danger" ? "bg-danger" : status.tone === "warn" ? "bg-warn" : "pulse-dot bg-leaf"}`} />
          Cardano Preprod · {status.text}
        </div>
      )}
    </header>
  );
}
