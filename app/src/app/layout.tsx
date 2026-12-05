import type { Metadata, Viewport } from "next";
import { Fraunces } from "next/font/google";
import { Toaster } from "sonner";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { PartyProvider } from "@/lib/useParty";
import { WalletProvider } from "@/lib/useWallet";
import { TxProgress } from "@/components/TxProgress";
import { ClientOnly } from "@/components/ClientOnly";

const fraunces = Fraunces({ subsets: ["latin"], axes: ["opsz"], variable: "--font-fraunces", display: "swap" });

export const metadata: Metadata = {
  title: "TeaTrail · Ceylon tea, verified",
  description: "Tamper-proof lot passports on Cardano and sealed-bid auctions on Midnight.",
};

export const viewport: Viewport = { themeColor: "#f5f0e6" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${fraunces.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <ClientOnly>
        <WalletProvider>
        <PartyProvider>
          <Nav />
          <TxProgress />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">{children}</main>
          <footer className="border-t border-line">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-6 text-xs text-muted sm:px-6">
              <span>TeaTrail by BlockWeave · UniHack 2026</span>
              <span>Testnets only · Cardano Preprod and Midnight testnet</span>
            </div>
          </footer>
          <Toaster
            position="bottom-right"
            toastOptions={{
              actionButtonStyle: { background: "var(--leaf)", color: "#fff", borderRadius: "8px" },
              style: { background: "var(--paper)", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: "14px", boxShadow: "var(--shadow-lift)" },
            }}
          />
        </PartyProvider>
        </WalletProvider>
        </ClientOnly>
      </body>
    </html>
  );
}
