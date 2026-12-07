import credits from "../../../public/assets/img/credits.json";

// The photographs on this site are licensed stand-ins from Wikimedia Commons, credited here.
const USED = ["f161487770", "f90482374"];

export default function CreditsPage() {
  const photos = credits.photos.filter((p) => USED.includes(p.id));
  return (
    <div className="wrap max-w-3xl py-12 sm:py-16">
      <h1 className="display text-[clamp(2rem,4.5vw,3.25rem)]">Photograph credits</h1>
      <p className="lede mt-4">
        These photographs come from Wikimedia Commons under the licences below. They are stand-ins: they show tea country
        in Sri Lanka, not the estates in this demo.
      </p>
      <ul className="mt-10 divide-y divide-rule rounded-doc border border-rule bg-sheet">
        {photos.map((p) => (
          <li key={p.id} className="grid gap-1 p-5 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-6">
            <div>
              <p className="font-semibold">{p.alt}</p>
              <p className="text-sm text-ink-2">by {p.by}</p>
            </div>
            <div className="flex gap-4 text-sm">
              <a className="text-maroon underline" href={p.licenceUrl} target="_blank" rel="noreferrer">{p.licence}</a>
              <a className="text-maroon underline" href={p.page} target="_blank" rel="noreferrer">Source</a>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
