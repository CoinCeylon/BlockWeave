"use client";

// Claim page for ONE pack. The pack's secret code is in the URL fragment (#...), which browsers never send to a
// server, so it cannot end up in server logs or Referer headers.
//
// Opening this page only LOOKS (POST /api/packs/status, read only). The pack is registered only when the person
// taps "Register this pack", which sends POST /api/packs/claim.
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";

type View = {
  state: "claimable" | "claimed_now" | "registered_here" | "registered_elsewhere" | "not_ready";
  lotName: string;
  specimen: boolean;
  claimedAt?: number;
  reason?: string;
};
type Phase = { kind: "loading" } | { kind: "nocode" } | { kind: "error"; message: string } | { kind: "view"; view: View };

const dateOf = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

async function post(path: string, code: string): Promise<{ ok: true; view: View } | { ok: false; message: string }> {
  try {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }), credentials: "same-origin" });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.state) return { ok: true, view: body as View };
    return { ok: false, message: body?.message ?? "Something went wrong. Nothing was registered." };
  } catch {
    return { ok: false, message: "Could not reach the server. Nothing was registered." };
  }
}

const subscribeHash = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};
const readHash = () => decodeURIComponent(window.location.hash.replace(/^#/, "")).trim().slice(0, 100);

export default function ClaimPage() {
  // null while rendering on the server, "" when the link has no code
  const code = useSyncExternalStore(subscribeHash, readHash, () => null);
  const [result, setResult] = useState<{ code: string; phase: Phase } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!code) return;
    let live = true;
    post("/api/packs/status", code).then((r) => { if (live) setResult({ code, phase: r.ok ? { kind: "view", view: r.view } : { kind: "error", message: r.message } }); });
    return () => { live = false; };
  }, [code]);

  const phase: Phase = code === "" ? { kind: "nocode" } : code && result?.code === code ? result.phase : { kind: "loading" };

  async function register() {
    if (!code || busy) return;
    setBusy(true);
    const r = await post("/api/packs/claim", code);
    setBusy(false);
    setResult({ code, phase: r.ok ? { kind: "view", view: r.view } : { kind: "error", message: r.message } });
  }

  const view = phase.kind === "view" ? phase.view : null;

  return (
    <div className="wrap max-w-xl py-10 sm:py-14">
      <p className="field">Pack registration</p>
      <h1 className="display mt-2 text-[clamp(1.75rem,5vw,2.5rem)]">Register this pack</h1>

      {view?.specimen && (
        <div className="notice notice-warn mt-5">
          <b>Specimen pack.</b> This is demo data for the TeaTrail prototype, not a real shipment.
        </div>
      )}

      <div className="mt-6 space-y-4" aria-live="polite">
        {phase.kind === "loading" && <p className="text-ink-2">Checking this pack…</p>}

        {phase.kind === "nocode" && (
          <div className="notice notice-warn">
            This page needs the full link from the pack&apos;s claim QR code. Please scan the QR code again.
          </div>
        )}

        {phase.kind === "error" && <div className="notice notice-danger">{phase.message}</div>}

        {view?.state === "not_ready" && (
          <div className="notice notice-warn">
            <p className="font-semibold">This pack cannot be registered yet.</p>
            <p className="mt-1 text-sm">{view.reason}</p>
          </div>
        )}

        {view?.state === "claimable" && (
          <div className="panel space-y-4">
            <p>
              The tea in this pack was recorded as <b>exported</b>. Registering links this pack to <b>this browser</b>, once. It takes one tap
              and no account.
            </p>
            <p className="text-sm text-muted">
              Opening this page did not register anything. The first person to tap the button below is the one it is registered to.
            </p>
            <button className="btn w-full" onClick={register} disabled={busy}>{busy ? "Registering…" : "Register this pack"}</button>
          </div>
        )}

        {view?.state === "claimed_now" && (
          <div className="notice notice-ok">
            <p className="font-semibold">Registered to this device.</p>
            <p className="mt-1 text-sm">This pack is now linked to this browser{view.claimedAt ? ` (${dateOf(view.claimedAt)})` : ""}. If you scan it again here, you will see this message.</p>
          </div>
        )}

        {view?.state === "registered_here" && (
          <div className="notice notice-ok">
            <p className="font-semibold">Registered to this device.</p>
            <p className="mt-1 text-sm">You registered this pack{view.claimedAt ? ` on ${dateOf(view.claimedAt)}` : ""}.</p>
          </div>
        )}

        {view?.state === "registered_elsewhere" && (
          <div className="notice notice-warn">
            <p className="font-semibold">Already registered{view.claimedAt ? ` on ${dateOf(view.claimedAt)}` : ""}.</p>
            <p className="mt-1 text-sm">This pack may be copied or resold.</p>
          </div>
        )}

        {view && (
          <p className="text-sm text-ink-2">
            <Link className="text-maroon underline" href={`/lot/${view.lotName}`}>See this lot&apos;s passport</Link>, the public record of where the tea
            has been.
          </p>
        )}
      </div>

      <p className="mt-8 text-xs leading-relaxed text-muted">
        Registration shows only that this pack was registered first from one browser. It does not prove the tea inside is genuine, and a pack can still
        be copied or refilled. The lot passport is the record to check.
      </p>
    </div>
  );
}
