"use client";

import { useSyncExternalStore } from "react";

/**
 * A tiny bridge between pages and the lazily loaded wallet stack (AccountDock → ConnectButton).
 * Pages read the account and ask for transactions through here, so they never import Privy and stay
 * light; ConnectButton publishes into it once the wallet stack has loaded.
 */
export type Tx = { to: `0x${string}`; data: `0x${string}`; value?: bigint };
/** EIP-712 typed data, as a wallet signs it (eth_signTypedData_v4). */
export type TypedData = { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> };
export type WalletState = {
  address: `0x${string}` | null;
  /** On the network this deployment settles on (network.ts); the name is historical. */
  onMonad: boolean;
  /** Asks the connected wallet to send a transaction; resolves with its hash. */
  send: ((tx: Tx) => Promise<`0x${string}`>) | null;
  /** Asks the connected wallet to sign a plain-text message (proves who is acting); resolves with the signature. */
  sign: ((message: string) => Promise<`0x${string}`>) | null;
  /** Asks the connected wallet to sign EIP-712 typed data (a Permit2 allowance for a swap); resolves with the signature. */
  signTyped: ((data: TypedData) => Promise<`0x${string}`>) | null;
  /** How they signed in: their email, or their wallet's name. */
  via: string | null;
  /** For email sign-ins: the Privy session token, which lets Weep cover their first network fee. */
  token: (() => Promise<string | null>) | null;
};

const EMPTY: WalletState = { address: null, onMonad: false, send: null, sign: null, signTyped: null, via: null, token: null };
let state: WalletState = EMPTY;
const listeners = new Set<() => void>();

export function publishWallet(next: WalletState | null) {
  state = next ?? EMPTY;
  listeners.forEach((l) => l());
}

export function useWallet(): WalletState {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => state,
    () => EMPTY,
  );
}

/** Open Weep's sign-in window (loads the wallet stack first if it isn't loaded yet). */
export function requestConnect() {
  window.dispatchEvent(new Event("weep:connect"));
}
