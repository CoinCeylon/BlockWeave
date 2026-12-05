---
version: 1
slug: "app-src-app-page-tsx"
primary_target: "app/src/app/page.tsx"
related_targets: ["app/src/app/lot/[id]/page.tsx","app/src/app/auction/page.tsx","app/src/app/estate/page.tsx","app/src/app/checkpoint/page.tsx"]
---

# TeaTrail app: landing, lot passport, auction, estate, checkpoint

Scope: the whole web app in `app/`. Landing (`/`) is Persuade (judges, exporters); lot passport (`/lot/[id]`) is Persuade/Read (buyers scanning a pack); estate, checkpoint, auction are Operate. Light theme: exporters at Colombo desks in daylight, estate staff outdoors on phones, judges on a hall projector.

Confirmed answers: home becomes a landing page with the lot register on it; passport and auction get equal craft; licensed stand-in photographs allowed (Wikimedia Commons CC0 / CC BY-SA, credited in the footer).

Must not change: data layer, wallet/chain logic, write gates, sale handoff, demo-manual labelling, honest demo/testnet statements.

## Direction contract

THESIS: TeaTrail stops fake Ceylon tea, so every lot is issued the document language money and passports use to resist forgery. Refuses the green-leaf traceability SaaS dashboard and the dark crypto-neon chain site.

OWN-WORLD: Passport-cover maroon fields; cool tinted security paper (never cream) with a pale iris underprint; intaglio-black ink; copper foil seals (tea-liquor copper); red numbering-machine serials for lot numbers and live prices. Guilloche rosettes drawn as live SVG line, fine hatching, microtext rules, a security-envelope tint that masks sealed bids, a passport MRZ strip built from the lot's real data. Expanded grotesk display (Archivo, wide), mono only for serials and MRZ.

STORY: Visitors grasp in one screen that a lot of tea now carries a forgery-proof passport, see a real one, check a lot themselves, then see the sealed auction keep bids secret.

FIRST VIEWPORT: Landing: one security-printed certificate sheet spans the viewport; rosette draws itself once at right; expanded headline set into the sheet; red serial top-right; working "Check a lot" field plus demo-lot shortcut as the primary action, inside the sheet.

FORM: Security Print, grounded candidate 4 of 7. seed:d4a7fcd5a5e9d3a1. Signature interaction: the guilloche rosette draws once (2s, ease-in-out) and locks into a copper seal when a passport's history checks out; motion grammar per Emil Kowalski (press scale, strong ease-out, no entrance on frequent screens, reduced motion collapses).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
