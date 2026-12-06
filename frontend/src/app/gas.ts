"use client";

import { gasPrice, monBalance, waitForReceipt } from "./chain";
import { NET } from "./network";
import type { WalletState } from "./wallet-bridge";

/**
 * Makes sure a wallet can pay Monad's network fee before Weep asks it to send anything.
 * Enough MON already: carry on. An email wallet that's short: Weep covers it (POST /api/gas, from Weep's
 * sponsor wallet), and this waits until it lands. Anything else, or if covering isn't switched on: false, and
 * the page points to Monad's faucet.
 */
// 0.05 MON on Monad (the same line the server uses); 0.003 ETH on Sepolia, enough for a swap and a payout
export const ENOUGH = NET.id === "sepolia" ? BigInt(3) * BigInt(10) ** BigInt(15) : BigInt(5) * BigInt(10) ** BigInt(16);

/**
 * What the swap and the payout can cost in network fees, from the live gas price with double headroom: about
 * 400k gas for the approvals and the swap, plus the payout (120k, and 45k per person). On Monad, the fixed line.
 */
export async function feeBudget(people: number): Promise<bigint> {
  if (NET.id !== "sepolia") return ENOUGH;
  const units = BigInt(520_000 + 45_000 * Math.max(1, people));
  return (await gasPrice()) * BigInt(2) * units;
}

export async function ensureGas(wallet: WalletState): Promise<boolean> {
  if (!wallet.address) return false;
  const balance = await monBalance(wallet.address);
  if (balance >= ENOUGH) return true;
  if (wallet.token) {
    try {
      const token = await wallet.token();
      if (token) {
        const res = await fetch("/api/gas", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ address: wallet.address }),
        });
        const data = (await res.json().catch(() => ({}))) as { hash?: string };
        if (res.ok && data.hash) await waitForReceipt(data.hash, 30000);
        if ((await monBalance(wallet.address)) > balance) return true;
      }
    } catch {}
  }
  return balance > BigInt(0); // a little MON may still be enough; with none at all, the faucet it is
}
