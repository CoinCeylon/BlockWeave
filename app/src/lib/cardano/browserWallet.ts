// Browser side: a minimal CIP-30 client (Lace, Eternl, Nami, …). No Mesh, no keys, no chain code: it only
//   * finds the wallets the browser has installed,
//   * connects to one (the wallet shows its own approval popup),
//   * returns the address the wallet is currently using, and
//   * asks the wallet to sign a transaction that the TeaTrail server built (the wallet shows what it signs).
// The wallet's keys never leave the wallet; this file never sees a seed phrase.

export type InstalledWallet = { id: string; name: string; icon?: string };

type Cip30Api = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
};
type Cip30Entry = { enable?: (a?: unknown) => Promise<Cip30Api>; isEnabled?: () => Promise<boolean>; name?: string; icon?: string };

const registry = (): Record<string, Cip30Entry> => {
  const c = (typeof window !== "undefined" ? (window as unknown as { cardano?: Record<string, Cip30Entry> }).cardano : undefined) ?? {};
  return c;
};

/** Wallets present in this browser. Extensions may inject a moment after load, so call again if the list is empty. */
export function installedWallets(): InstalledWallet[] {
  return Object.entries(registry())
    .filter(([, w]) => w && typeof w.enable === "function")
    .map(([id, w]) => ({ id, name: w.name ?? id, icon: w.icon }));
}

/** Turns a CIP-30 failure into a sentence a person can act on. */
export function walletErrorMessage(e: unknown, doing: "connect" | "sign"): string {
  const err = e as { code?: number; info?: string; message?: string } | null;
  const text = err?.info ?? err?.message ?? "";
  if (doing === "sign") {
    if (err?.code === 2) return "You declined to sign in the wallet. Nothing was sent.";
    if (err?.code === 1) return `The wallet could not sign this transaction${text ? `: ${text}` : ""}. Check that the wallet account is the one this step needs.`;
    return `Signing failed${text ? `: ${text}` : ""}.`;
  }
  if (err?.code === -3 || /declin|refus|reject|cancel/i.test(text)) return "You declined the connection in the wallet.";
  return `Could not connect to the wallet${text ? `: ${text}` : ""}.`;
}

let current: { id: string; api: Cip30Api } | null = null;

/** Connects (the wallet pops up an approval the first time). Only Cardano test networks (id 0) are accepted. */
export async function connectWallet(id: string): Promise<{ id: string; name: string; addressHex: string }> {
  const entry = registry()[id];
  if (!entry?.enable) throw new Error("That wallet is not installed in this browser.");
  let api: Cip30Api;
  try { api = await entry.enable(); } catch (e) { throw new Error(walletErrorMessage(e, "connect")); }
  const net = await api.getNetworkId();
  if (net !== 0) throw new Error("This wallet is on Cardano mainnet. Switch it to the Preprod test network, then connect again.");
  current = { id, api };
  return { id, name: entry.name ?? id, addressHex: await api.getChangeAddress() };
}

/** Reconnects without a popup, only if the user already approved this site for that wallet. null otherwise. */
export async function reconnectWallet(id: string): Promise<{ id: string; name: string; addressHex: string } | null> {
  const entry = registry()[id];
  if (!entry?.enable || !entry.isEnabled) return null;
  try { if (!(await entry.isEnabled())) return null; } catch { return null; }
  try { return await connectWallet(id); } catch { return null; }
}

export function disconnectWallet() { current = null; }
export const connectedWalletId = () => current?.id ?? null;

/** The address the wallet is using right now (so switching accounts in the wallet is picked up). */
export async function currentAddressHex(): Promise<string> {
  if (!current) throw new Error("Connect your wallet first (top right).");
  return current.api.getChangeAddress();
}

/** Asks the wallet to sign. Returns the wallet's witness set (hex CBOR); the server merges it into the transaction. */
export async function signWithWallet(unsignedTx: string): Promise<string> {
  if (!current) throw new Error("Connect your wallet first (top right).");
  try { return await current.api.signTx(unsignedTx, true); } catch (e) { throw new Error(walletErrorMessage(e, "sign")); }
}
