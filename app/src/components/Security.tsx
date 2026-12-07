// The Security Print kit: guilloche rosettes, seals, the SPECIMEN overprint and a passport MRZ line.
// Guilloche = hypotrochoid curves (the spirograph maths banknote engravers use), drawn as SVG line.
import { STAGES, type LotWithHistory } from "@/lib/types";

type Layer = { R: number; r: number; d: number; stroke: string; width?: number; opacity?: number };

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const cache = new Map<string, string>();

/** One closed hypotrochoid as an SVG path (integer R and r so the curve closes). */
function trochoid(R: number, r: number, d: number): string {
  const key = `${R}/${r}/${d}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const turns = r / gcd(R, r); // laps until the curve meets itself
  const steps = Math.min(4000, Math.round(turns * 220));
  const k = (R - r) / r;
  let p = "";
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * turns * 2 * Math.PI;
    const x = (R - r) * Math.cos(t) + d * Math.cos(k * t);
    const y = (R - r) * Math.sin(t) - d * Math.sin(k * t);
    p += `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  cache.set(key, p);
  return p;
}

const ROSETTE: Layer[] = [
  { R: 140, r: 54, d: 84, stroke: "var(--guilloche)", width: 0.8, opacity: 0.5 },
  { R: 140, r: 35, d: 62, stroke: "var(--copper)", width: 0.7, opacity: 0.55 },
  { R: 120, r: 45, d: 30, stroke: "var(--maroon)", width: 0.7, opacity: 0.4 },
  { R: 96, r: 36, d: 52, stroke: "var(--guilloche)", width: 0.6, opacity: 0.45 },
];

/**
 * A guilloche rosette. `engrave` draws it once (first-visit moments only: landing hero, scanned passport);
 * reduced motion shows it finished.
 */
export function Rosette({ className, engrave = false, layers = ROSETTE, hair }: { className?: string; engrave?: boolean; layers?: Layer[]; hair?: number }) {
  // `hair`: stroke width in viewBox units for a large engraved rosette (non-scaling strokes break the engrave dash)
  return (
    <svg viewBox="-160 -160 320 320" className={`${className ?? ""} ${engrave ? "engrave" : ""}`} aria-hidden fill="none">
      {layers.map((l, i) => (
        <path
          key={i}
          d={trochoid(l.R, l.r, l.d)}
          pathLength={1}
          stroke={l.stroke}
          strokeWidth={hair ? hair * (l.width ?? 0.7) : (l.width ?? 0.7)}
          vectorEffect={hair ? undefined : "non-scaling-stroke"}
          strokeOpacity={l.opacity ?? 0.5}
          style={engrave ? ({ "--d": `${i * 160}ms` } as React.CSSProperties) : undefined}
        />
      ))}
    </svg>
  );
}

/** A round foil seal: a small rosette inside a ring of lettering. */
export function Seal({ text, className, tone = "copper" }: { text: string; className?: string; tone?: "copper" | "light" }) {
  const c = tone === "light" ? "var(--maroon-ink)" : "var(--copper)";
  const id = `seal-${text.replace(/\W/g, "").slice(0, 12)}`;
  return (
    <svg viewBox="-100 -100 200 200" className={className} role="img" aria-label={text}>
      <defs>
        <path id={id} d="M -72 0 a 72 72 0 1 1 144 0 a 72 72 0 1 1 -144 0" />
      </defs>
      <circle r="96" fill={tone === "light" ? "none" : "var(--sheet)"} stroke={c} strokeWidth="1.5" />
      <circle r="88" fill="none" stroke={c} strokeWidth="0.6" />
      <circle r="58" fill="none" stroke={c} strokeWidth="0.6" />
      <text fill={c} fontSize="13" fontWeight="700" fontFamily="var(--font-archivo), sans-serif">
        {/* the ring holds ~44 characters: repeat short legends twice, long ones once, spread evenly round the circle */}
        <textPath href={`#${id}`} textLength={448} lengthAdjust="spacing">{(text.length <= 20 ? `${text} · ${text} · ` : `${text} · `).toUpperCase()}</textPath>
      </text>
      <g transform="scale(0.36)">
        {[
          { R: 140, r: 54, d: 84 },
          { R: 120, r: 45, d: 30 },
        ].map((l, i) => (
          <path key={i} d={trochoid(l.R, l.r, l.d)} fill="none" stroke={c} strokeWidth={0.6} strokeOpacity={0.9} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
    </svg>
  );
}

/** Banknote SPECIMEN overprint: demo data is marked as a sample, never passed off as a real record. */
export function Specimen({ className = "" }: { className?: string }) {
  return (
    <div className={`pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden ${className}`} aria-hidden>
      <span
        className="-rotate-[18deg] font-display text-[clamp(2.5rem,9vw,6.5rem)] font-extrabold tracking-[0.22em] text-transparent select-none"
        style={{ WebkitTextStroke: "1.5px rgb(23 121 74 / 0.22)", fontStretch: "125%" }}
      >
        SPECIMEN
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- MRZ (ICAO 9303 style)
const mrzClean = (s: string) => s.toUpperCase().normalize("NFD").replace(/[^A-Z0-9]+/g, "<");
const pad = (s: string, n: number) => (s + "<".repeat(n)).slice(0, n);
function check(s: string): number {
  const w = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const v = ch === "<" ? 0 : /\d/.test(ch) ? +ch : ch.charCodeAt(0) - 55;
    sum += v * w[i % 3];
  }
  return sum % 10;
}

/** Two 44-character machine-readable lines built from the lot's real data, with ICAO 7-3-1 check digits. */
export function mrzLines(lot: LotWithHistory): [string, string] {
  const l1 = pad(`LP<LKA${mrzClean(lot.region)}<<${mrzClean(lot.grade)}`, 44);
  const doc = mrzClean(lot.lotName.slice(0, 9));
  const d = new Date(lot.harvestDate);
  const ymd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const kg = String(Math.min(lot.weightKg, 999999)).padStart(6, "0");
  const stage = String(STAGES.indexOf(lot.stage) + 1);
  const body = `${doc}${check(doc)}LKA${ymd}${check(ymd)}${kg}${check(kg)}S${stage}`;
  const l2 = pad(body, 43);
  return [l1, l2 + check(l2)];
}

export function Mrz({ lot, className = "" }: { lot: LotWithHistory; className?: string }) {
  const [a, b] = mrzLines(lot);
  return (
    <div className={`overflow-hidden font-mono text-[clamp(8.5px,1.55vw,13px)] leading-[1.7] tracking-[0.14em] text-ink/75 ${className}`}
      role="img" aria-label={`Machine-readable lot line: ${lot.region} ${lot.grade}, ${lot.weightKg} kilograms, stage ${lot.stage}`}>
      <p className="whitespace-nowrap">{a}</p>
      <p className="whitespace-nowrap">{b}</p>
    </div>
  );
}

/** "Nº 0002" style serial for a position in the register. */
export const serialNo = (n: number) => `Nº ${String(n).padStart(4, "0")}`;
