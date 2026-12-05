/**
 * What a person sees when something fails. Weep's own messages are short plain sentences and pass through as they
 * are. Errors from wallets, RPCs and libraries are not shown raw: they carry call data, addresses, stack details and
 * library versions. The common ones become a plain sentence; anything else becomes the fallback.
 */
const KNOWN: [RegExp, string][] = [
  [/insufficient funds/i, "Your wallet doesn't have enough for this, including the network fee."],
  [/nonce (too low|has already been used)|replacement transaction underpriced|already known/i, "Your wallet has another transaction waiting. Let it finish, then try again."],
  [/(network|chain).*(mismatch|does not match)|wrong network|unsupported chain/i, "Your wallet is on another network. Switch networks, then try again."],
  [/timeout|timed out|took too long/i, "The network took too long to answer. Try again."],
  [/failed to fetch|network ?error|fetch failed|ECONNREFUSED/i, "Couldn't reach the network. Check your connection and try again."],
  [/execution reverted|reverted/i, "The network turned it down. Nothing was sent."],
];

const TECHNICAL = /\n|Request Arguments|Contract Call|Details:|Version:|viem@|docs?\s*:|https?:\/\/|0x[0-9a-fA-F]{40,}|JSON-RPC|RPC error|stack|TypeError|ReferenceError|undefined|null/;

export function friendly(e: unknown, fallback: string): string {
  const raw = (e as { shortMessage?: string; message?: string } | null)?.shortMessage || (e as Error | null)?.message || "";
  const msg = String(raw).trim();
  if (!msg) return fallback;
  for (const [re, text] of KNOWN) if (re.test(msg)) return text;
  if (TECHNICAL.test(msg) || msg.length > 320) return fallback;
  return msg;
}
