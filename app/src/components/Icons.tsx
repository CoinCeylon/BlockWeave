// Small inline icon set (24px grid, 1.75 stroke). Decorative by default: aria-hidden.
import type { Role, Stage } from "@/lib/types";

type P = { className?: string };
const base = (className = "h-4 w-4") => ({
  className, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75,
  strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true,
});

export const LeafIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15" /><path d="M5 19c3-4 6-6 10-8" /></svg>
);
export const FactoryIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M3 20V10l6 3V9l6 3V5h4v15z" /><path d="M7 16h2M12 16h2M17 16h1" /></svg>
);
export const ScaleIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 4v16M6 20h12M5 8h14" /><path d="m5 8-2.5 6a3 3 0 0 0 5 0zM19 8l-2.5 6a3 3 0 0 0 5 0z" /></svg>
);
export const GavelIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="m14 4 6 6M11 7l6 6M12.5 5.5l-6 6M18.5 11.5l-6 6M9 14l-6 6" /></svg>
);
export const ShipIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M3 17c2 2 4 2 6 0s4-2 6 0 4 2 6 0" /><path d="M5 14 4 10h16l-1 4M8 10V6h8v4M12 3v3" /></svg>
);
export const LockIcon = ({ className }: P) => (
  <svg {...base(className)}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
);
export const CheckIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
);
export const ArrowRightIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);
export const ExternalIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" /></svg>
);
export const CopyIcon = ({ className }: P) => (
  <svg {...base(className)}><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" /></svg>
);
export const ShieldIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z" /><path d="m9 12 2 2 4-4" /></svg>
);
export const EyeIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7" /><circle cx="12" cy="12" r="2.5" /></svg>
);
export const WalletIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M4 7a2 2 0 0 1 2-2h11v4" /><rect x="4" y="9" width="16" height="10" rx="2" /><path d="M16 14h.01" /></svg>
);
export const PlusIcon = ({ className }: P) => (
  <svg {...base(className)}><path d="M12 5v14M5 12h14" /></svg>
);

/** The icon for the role that signs each stage. */
export const STAGE_ICON: Record<Stage, (p: P) => React.JSX.Element> = {
  Harvested: LeafIcon,
  Processed: FactoryIcon,
  Brokered: ScaleIcon,
  Sold: GavelIcon,
  Exported: ShipIcon,
};

export const ROLE_LABEL: Record<Role, string> = {
  estate: "Estate",
  factory: "Factory",
  broker: "Broker",
  auctioneer: "Auction house",
  exporter: "Exporter",
};
