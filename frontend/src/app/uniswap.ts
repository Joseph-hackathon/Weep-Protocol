import { getAddress } from "viem";
import { NET } from "./network";

/**
 * Funding a payout through the Uniswap Trading API: when the payer doesn't hold enough of the payout token,
 * Weep quotes the exact shortfall (EXACT_OUTPUT) from an asset they do hold, the payer signs the swap, and the
 * payout only unlocks once the swapped balance is confirmed on-chain. Two transactions, never one: the swap
 * (Fund), then WeepPay (Settle). Calls go through /api/fund so the API key stays on the server.
 */
export const NATIVE = "0x0000000000000000000000000000000000000000" as const;
/** The only contracts a funding transaction may go to: Uniswap's Universal Router 2.1.2 on Sepolia, and Permit2 as the
 *  spender of a token approval. Whatever the API returns, the wallet is never asked to send anywhere else. */
export const UNIVERSAL_ROUTER = "0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3" as const;
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;
/** An approval transaction is exactly `approve(Permit2, …)` on the funding token itself. */
export const isPermit2Approval = (tx: Tx, token: string) =>
  tx.to.toLowerCase() === token.toLowerCase() && tx.data.toLowerCase().startsWith("0x095ea7b3" + PERMIT2.slice(2).toLowerCase().padStart(64, "0")) && !BigInt(tx.value || "0");

export type FundToken = { address: `0x${string}`; symbol: string; decimals: number };

/**
 * What a payer may fund from: the network's native asset, plus any ERC-20s listed in NEXT_PUBLIC_FUND_TOKENS
 * ("0xaddress:SYMBOL:decimals,…"). A token isn't trusted because a record or a quote names it: only this list counts.
 */
export const FUND_TOKENS: FundToken[] = [
  { address: NATIVE, symbol: NET.chain.nativeCurrency.symbol, decimals: NET.chain.nativeCurrency.decimals },
  ...(process.env.NEXT_PUBLIC_FUND_TOKENS || "").split(",").map((t) => t.trim()).filter(Boolean).flatMap((t) => {
    const [address, symbol, decimals] = t.split(":");
    return /^0x[0-9a-fA-F]{40}$/.test(address ?? "") && symbol && Number(decimals) >= 0
      // Checksummed here, so an address pasted in any letter case still works with viem's strict checks
      ? [{ address: getAddress(address.toLowerCase()), symbol, decimals: Number(decimals) }] : [];
  }),
];

export type Tx = { to: `0x${string}`; from?: `0x${string}`; data: `0x${string}`; value?: string; chainId?: number; gasLimit?: string };
export type Permit = { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; values: Record<string, unknown> } | null;

/** The parts of a classic quote the payer reviews before signing. */
export type FundQuote = {
  routing: string;
  quote: Record<string, unknown> & {
    input?: { amount?: string; token?: string; maximumAmount?: string };
    output?: { amount?: string; token?: string; minimumAmount?: string };
    priceImpact?: number;
    routeString?: string;
    gasFeeUSD?: string;
    slippage?: number;
  };
  permitData: Permit;
  swapTransaction?: Tx | null;
  requestId?: string;
  receivedAt: number;
};

/** A quote older than 30 seconds is fetched again before anything is signed. */
export const QUOTE_TTL_MS = 30_000;

async function call<T>(step: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/fund", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step, ...body }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(fundError(data?.error));
  return data as T;
}

const ERRORS: Record<string, string> = {
  "not-configured": "Funding through Uniswap isn't switched on for this deployment.",
  "not-allowed": "That asset isn't on Weep's funding list.",
  NoRouteFoundError: "Uniswap found no route for this pair on this network right now.",
  QuoteAmountTooLowError: "That amount is too small to quote.",
  UnsupportedTokenError: "Uniswap doesn't support that token here.",
  UpstreamTimeoutError: "Uniswap took too long to answer. Try again.",
  "rate-limited": "Too many quotes in a short time. Wait a moment, then try again.",
  forbidden: "Funding only works from Weep itself.",
};
export const fundError = (code?: string) => (code && ERRORS[code]) || "Uniswap couldn't quote this just now. Try again.";

export const checkApproval = (walletAddress: string, token: string, amount: string) =>
  call<{ approval: Tx | null }>("approval", { walletAddress, token, amount });
export const getQuote = async (swapper: string, tokenIn: string, amountOut: string) =>
  ({ ...(await call<Omit<FundQuote, "receivedAt">>("quote", { swapper, tokenIn, amount: amountOut })), receivedAt: Date.now() }) as FundQuote;
export const buildSwap = (quote: FundQuote["quote"], permitData: Permit, signature?: string) =>
  call<{ swap: Tx }>("swap", { quote, ...(permitData && signature ? { permitData, signature } : {}) });
