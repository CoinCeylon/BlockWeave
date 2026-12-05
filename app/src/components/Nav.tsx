"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { isChainMode } from "@/lib/data";
import { useParty } from "@/lib/useParty";
import { useWallet } from "@/lib/useWallet";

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
  return (
    <header className="border-b border-line bg-paper">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-4 px-5 py-3">
        <Link href="/" className="font-serif text-xl font-semibold text-leaf">
          TeaTrail
        </Link>
        <nav className="flex gap-1">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`rounded-md px-3 py-1.5 text-sm ${
                path === l.href ? "bg-leaf-soft font-medium text-leaf" : "text-muted hover:text-ink"
              }`}
            >
              {l.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex flex-wrap items-center gap-3">
        {chain && (
          <div className="flex items-center gap-2 text-xs">
            {connected ? (
              <>
                <span className="rounded-md bg-leaf-soft px-2 py-1 text-leaf">
                  {connected.name} · {connected.role ? `${party.name}` : "not a registered role"}
                </span>
                <button className="text-muted underline" onClick={disconnect}>Disconnect</button>
              </>
            ) : installed.length === 0 ? (
              <span className="text-muted">
                No Cardano wallet found. Install Lace to sign.{" "}
                <button className="underline" onClick={refresh}>Check again</button>
              </span>
            ) : (
              installed.map((w) => (
                <button key={w.id} className="btn py-1.5 text-xs" disabled={busy || !writable} onClick={() => connect(w.id)}>
                  {busy ? "Connecting…" : `Connect ${w.name}`}
                </button>
              ))
            )}
          </div>
        )}
        <label className="flex min-w-0 items-center gap-2 whitespace-nowrap text-xs text-muted">
          {locked ? "Signed in as" : chain ? "Viewing as" : "Acting as"}
          <select
            className="input w-auto min-w-0 max-w-[15rem] truncate py-1.5"
            value={party.id}
            disabled={locked}
            onChange={(e) => setPartyId(e.target.value)}
            title={chain ? (locked ? "Your wallet decides this." : "Registered role keys on Cardano Preprod. Connect a wallet to sign as one of them.") : "Mock wallet."}
          >
            {parties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.role})
              </option>
            ))}
          </select>
        </label>
        </div>
      </div>
      {chain && (
        <p className="border-t border-line bg-leaf-soft px-5 py-1.5 text-center text-xs text-leaf">
          {chainError
            ? `Cardano Preprod: ${chainError}`
            : error
              ? `Wallet: ${error}`
              : !writable
                ? `Cardano Preprod · live chain data · read only${writeError ? ` (${writeError})` : ""}`
                : connected
                  ? "Cardano Preprod · live chain data · your wallet signs each step"
                  : "Cardano Preprod · live chain data · connect a registered wallet to record steps"}
        </p>
      )}
    </header>
  );
}
