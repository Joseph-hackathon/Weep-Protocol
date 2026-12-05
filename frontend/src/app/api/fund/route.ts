import { NextResponse } from "next/server";
import { NET } from "../../network";
import { FUND_TOKENS } from "../../uniswap";

/**
 * Fund: the Uniswap Trading API, proxied so UNISWAP_API_KEY never reaches the browser.
 *   approval — /check_approval: a Permit2 approval transaction if the funding token needs one
 *   quote    — /quote: EXACT_OUTPUT of the payout token, so the swap yields exactly the shortfall
 *   swap     — /swap: the executable transaction for a signed (or permit-free) classic quote
 * The chain and the output token are fixed to this deployment's payout token; the input must be on the funding
 * list. Nothing here signs or sends: the payer's wallet does both.
 */
const API = "https://trade-api.gateway.uniswap.org/v1";
const ROUTER_VERSION = "2.1.2";

const allowed = (t: unknown) => typeof t === "string" && FUND_TOKENS.some((f) => f.address.toLowerCase() === t.toLowerCase());
const isAddr = (a: unknown) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const isAmount = (a: unknown) => typeof a === "string" && /^[1-9][0-9]{0,40}$/.test(a);
/** A payout is at most 100 people; this caps one quote at 1,000,000 of the payout token, far above any real payout. */
const MAX_OUT = BigInt(1_000_000) * BigInt(10) ** BigInt(NET.token.decimals);
const MAX_BODY = 32_000; // a swap request carries the quote back; nothing legitimate comes close

/**
 * The key is Weep's, so the route answers Weep's own pages only (same-origin requests), and each visitor gets a few
 * requests a minute. Per server instance, which is enough to stop another site or a script from spending the key.
 */
const WINDOW_MS = 60_000, LIMIT = 30;
const hits = new Map<string, { n: number; t: number }>();
function limited(ip: string) {
  const now = Date.now(), h = hits.get(ip);
  if (!h || now - h.t > WINDOW_MS) { hits.set(ip, { n: 1, t: now }); if (hits.size > 5000) hits.clear(); return false; }
  h.n += 1;
  return h.n > LIMIT;
}
function sameOrigin(req: Request) {
  const origin = req.headers.get("origin"), host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try { return new URL(origin).host === host; } catch { return false; }
}

async function uniswap(path: string, body: unknown, key: string) {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "x-api-key": key, "x-universal-router-version": ROUTER_VERSION },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("fund", path, res.status, data?.errorCode ?? data?.error);
    // Only Uniswap's error code goes back; the page turns known codes into plain words
    const code = typeof data?.errorCode === "string" ? data.errorCode : "failed";
    return NextResponse.json({ error: code }, { status: res.status >= 500 ? 502 : 422 });
  }
  return NextResponse.json(data);
}

export async function POST(req: Request) {
  const key = process.env.UNISWAP_API_KEY;
  if (!key || !NET.uniswap) return NextResponse.json({ error: "not-configured" }, { status: 503 });
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return NextResponse.json({ error: "rate-limited" }, { status: 429 });
  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "not-allowed" }, { status: 413 });
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return NextResponse.json({ error: "not-allowed" }, { status: 400 }); }
  const chainId = NET.chain.id;

  if (body.step === "approval") {
    if (!isAddr(body.walletAddress) || !allowed(body.token) || !isAmount(body.amount)) return NextResponse.json({ error: "not-allowed" }, { status: 400 });
    return uniswap("/check_approval", { walletAddress: body.walletAddress, token: body.token, amount: body.amount, chainId }, key);
  }

  if (body.step === "quote") {
    if (!isAddr(body.swapper) || !allowed(body.tokenIn) || !isAmount(body.amount) || BigInt(body.amount as string) > MAX_OUT) return NextResponse.json({ error: "not-allowed" }, { status: 400 });
    return uniswap("/quote", {
      type: "EXACT_OUTPUT",
      amount: body.amount,
      tokenIn: body.tokenIn,
      tokenOut: NET.token.address,
      tokenInChainId: chainId,
      tokenOutChainId: chainId,
      swapper: body.swapper,
      recipient: body.swapper,
      autoSlippage: "DEFAULT",
      routingPreference: "BEST_PRICE",
      protocols: ["V2", "V3", "V4"],
      permitAmount: "EXACT",
    }, key);
  }

  if (body.step === "swap") {
    const quote = body.quote as Record<string, unknown> | undefined;
    const out = (quote?.output as { token?: string } | undefined)?.token;
    if (!quote || Number(quote.chainId) !== chainId || typeof out !== "string" || out.toLowerCase() !== NET.token.address.toLowerCase())
      return NextResponse.json({ error: "not-allowed" }, { status: 400 });
    const signed = typeof body.signature === "string" && /^0x[0-9a-fA-F]{130,}$/.test(body.signature) && body.permitData && typeof body.permitData === "object";
    return uniswap("/swap", { quote, ...(signed ? { signature: body.signature, permitData: body.permitData } : {}), refreshGasPrice: true, simulateTransaction: true }, key);
  }

  return NextResponse.json({ error: "bad-step" }, { status: 400 });
}
