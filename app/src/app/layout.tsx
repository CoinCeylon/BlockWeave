import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Archivo, Martian_Mono } from "next/font/google";
import { Toaster } from "sonner";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { PartyProvider } from "@/lib/useParty";
import { WalletProvider } from "@/lib/useWallet";
import { TxProgress } from "@/components/TxProgress";
import { ClientOnly } from "@/components/ClientOnly";

const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--font-archivo", display: "swap" });
const martian = Martian_Mono({ subsets: ["latin"], variable: "--font-martian", display: "swap" });

export const metadata: Metadata = {
  title: "TeaTrail · Ceylon tea, verified",
  description: "Tamper-proof lot passports on Cardano and sealed-bid auctions on Midnight.",
};

export const viewport: Viewport = { themeColor: "#1d4a38" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${martian.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <ClientOnly>
        <WalletProvider>
        <PartyProvider>
          <Nav />
          <TxProgress />
          <main className="flex-1">{children}</main>
          <footer className="cover">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-6 text-xs text-maroon-soft sm:px-8">
              <span>TeaTrail by BlockWeave · UniHack 2026 · Testnets only: Cardano Preprod and Midnight testnet</span>
              <Link href="/credits" className="underline decoration-maroon-soft/40 hover:text-maroon-ink">Photographs via Wikimedia Commons</Link>
            </div>
          </footer>
          <Toaster
            position="bottom-right"
            toastOptions={{
              actionButtonStyle: { background: "var(--maroon)", color: "var(--maroon-ink)", borderRadius: "6px" },
              style: { background: "var(--sheet)", color: "var(--ink)", border: "1px solid var(--rule-2)", borderRadius: "12px", boxShadow: "var(--shadow-lift)", fontFamily: "var(--font-archivo)" },
            }}
          />
        </PartyProvider>
        </WalletProvider>
        </ClientOnly>
      </body>
    </html>
  );
}
