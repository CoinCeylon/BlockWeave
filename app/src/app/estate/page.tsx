"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ArrowRightIcon, LockIcon, PlusIcon } from "@/components/Icons";
import { Rosette, Specimen } from "@/components/Security";
import { StageBadge, StageBar } from "@/components/Journey";
import { getSource, isChainMode } from "@/lib/data";
import { useLots } from "@/lib/useLots";
import { useParty, useWriteGate } from "@/lib/useParty";

const REGIONS = ["Nuwara Eliya", "Dimbula", "Uva", "Uda Pussellawa", "Kandy", "Sabaragamuwa", "Ruhuna"];
const GRADES = ["BOP", "BOPF", "FBOP", "OP", "OP1", "Pekoe", "Dust"];

export default function EstatePage() {
  const router = useRouter();
  const { party } = useParty();
  const gate = useWriteGate("estate");
  const { lots, reload } = useLots();
  const chain = isChainMode();
  const [form, setForm] = useState({
    region: REGIONS[0],
    grade: GRADES[1],
    weightKg: 500,
    harvestDate: new Date().toISOString().slice(0, 10),
    note: "",
  });
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const lot = await getSource().createLot(party, {
        ...form,
        weightKg: Number(form.weightKg),
        harvestDate: new Date(form.harvestDate).getTime(),
        note: form.note || "Harvested",
      });
      toast.success("Lot passport minted", {
        description: `${form.region} ${form.grade}, ${Number(form.weightKg).toLocaleString()} kg`,
        action: { label: "View", onClick: () => router.push(`/lot/${lot.lotName}`) },
      });
      reload();
    } catch (err) {
      toast.error("The passport was not minted", { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const mine = lots?.filter((l) => l.estate === party.id) ?? [];
  const harvested = form.harvestDate ? new Date(form.harvestDate).toLocaleDateString(undefined, { dateStyle: "medium" }) : "–";

  return (
    <div className="wrap space-y-10 py-8 sm:py-12">
      <header>
        <h1 className="display text-[clamp(2.2rem,5vw,3.75rem)]">Issue a lot passport</h1>
        <p className="lede mt-4">
          Minting creates one unique token for this lot on Cardano. Its origin (region, grade, weight, harvest date)
          can never be changed afterwards. Only approved estates can mint.
        </p>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.25fr_1fr]">
        <form onSubmit={submit} className="panel space-y-5 sm:p-7">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="region">Region</label>
              <select id="region" className="input" value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })}>
                {REGIONS.map((r) => <option key={r}>{r}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="harvest">Harvest date</label>
              <input id="harvest" className="input" type="date" min="2000-01-01" max="2100-12-31" value={form.harvestDate}
                onChange={(e) => setForm({ ...form, harvestDate: e.target.value })} />
            </div>
          </div>

          <fieldset>
            <legend className="label">Grade</legend>
            <div className="flex flex-wrap gap-1.5">
              {GRADES.map((g) => (
                <button key={g} type="button" className="chip" aria-pressed={form.grade === g} onClick={() => setForm({ ...form, grade: g })}>
                  {g}
                </button>
              ))}
            </div>
          </fieldset>

          <div>
            <label className="label" htmlFor="weight">Weight</label>
            <div className="relative">
              <input id="weight" className="input num pr-12" type="number" min={1} max={1_000_000} inputMode="numeric" value={form.weightKg}
                onChange={(e) => setForm({ ...form, weightKg: Number(e.target.value) })} />
              <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-sm text-muted">kg</span>
            </div>
          </div>

          <div>
            <label className="label" htmlFor="note">Note <span className="font-normal">(optional)</span></label>
            <input id="note" className="input" maxLength={256} placeholder="e.g. Hand-plucked at 1,800 m" value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </div>

          <div className="space-y-2 border-t border-line pt-5">
            <button className="btn w-full py-3" disabled={busy || !gate.ready}>
              {gate.ready ? <PlusIcon /> : <LockIcon />}
              {busy ? "Signing…" : chain ? "Mint with my wallet" : `Mint as ${party.name}`}
            </button>
            {!gate.ready && <p className="text-center text-xs text-muted">{gate.reason}</p>}
            {!chain && party.role !== "estate" && (
              <p className="text-center text-xs text-muted">
                Tip: switch &ldquo;Acting as&rdquo; to an estate. Other roles are refused, same as on chain.
              </p>
            )}
          </div>
        </form>

        {/* live preview of what gets written: the user sees the passport before signing */}
        <aside className="space-y-3" aria-label="Passport preview">
          <p className="text-sm font-medium text-ink-2">Preview of the data page</p>
          <div className="sheet overflow-hidden">
            <div className="cover flex items-center justify-between px-5 py-3">
              <span className="text-[12px] font-bold uppercase tracking-[0.18em]" style={{ fontStretch: "125%" }}>Lot passport · Ceylon tea</span>
              <span className="font-mono text-[10px] tracking-[0.12em] text-maroon-soft">UNISSUED</span>
            </div>
            <div className="underprint relative isolate px-5 pt-6 pb-5">
              <Rosette className="pointer-events-none absolute -top-16 -right-20 -z-10 h-72 w-72 opacity-70" />
              <Specimen />
              <p className="display relative text-4xl text-ink">{form.region}</p>
              <p className="display relative text-2xl text-maroon">{form.grade}</p>
              <dl className="relative mt-6 grid grid-cols-2 gap-4 text-sm">
                <div><dt className="field">Weight</dt><dd className="num mt-0.5 font-semibold">{Number(form.weightKg || 0).toLocaleString()} kg</dd></div>
                <div><dt className="field">Harvested</dt><dd className="mt-0.5 font-semibold">{harvested}</dd></div>
                <div className="col-span-2"><dt className="field">Estate</dt><dd className="mt-0.5 truncate font-semibold">{party.role === "estate" ? party.name : "Signed by the estate"}</dd></div>
              </dl>
              <div className="relative mt-6">
                <div className="flex gap-[3px]">
                  {[0, 1, 2, 3, 4].map((i) => <span key={i} className={`h-2 flex-1 rounded-full ${i === 0 ? "bg-maroon" : "bg-rule"}`} />)}
                </div>
                <p className="mt-2 text-xs text-ink-2">Starts at Harvested. Four more signed steps to export.</p>
              </div>
            </div>
          </div>
        </aside>
      </div>

      <section className="space-y-3">
        <h2 className="headline text-2xl">Lots from {party.name}</h2>
        {mine.length === 0 ? (
          <p className="panel-quiet text-sm text-muted">No lots from this party yet.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {mine.map((l) => (
              <Link key={l.lotName} href={`/lot/${l.lotName}`} className="panel card-link group space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{l.region} · {l.grade} · <span className="num">{l.weightKg.toLocaleString()} kg</span></span>
                  <StageBadge stage={l.stage} />
                </div>
                <StageBar stage={l.stage} />
                <span className="inline-flex items-center gap-1 text-xs font-medium text-maroon">
                  Passport <ArrowRightIcon className="h-3.5 w-3.5 transition-transform duration-200 ease-out group-hover:translate-x-0.5" />
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
