"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowUp, ArrowUpRight, BadgeCheck, Check, ChevronLeft, Plus, Repeat, TriangleAlert, X } from "lucide-react";
import { requestConnect, useWallet } from "../wallet-bridge";
import { AUSD, CENT, DECIMALS, EXPLORER, FAUCET, approveData, ausdAllowance, ausdBalance, feeDollars, feeOn, feeRate, mintData, monBalance, readFee, settlementToken, tokenBalance, transfersIn, waitForReceipt, type Fee, type Moved } from "../chain";
import { NET } from "../network";
import { AGENT_NAME, describeAsset, isEnsName, provenAccount, readAgent, resolveRecipient, type AgentProfile, type Recipient } from "../ens";
import { FUND_TOKENS, NATIVE, QUOTE_TTL_MS, UNIVERSAL_ROUTER, buildSwap, checkApproval, getQuote, isPermit2Approval, type FundQuote, type FundToken } from "../uniswap";
import { ensureGas, feeBudget } from "../gas";
import { MAX_RECIPIENTS, PAY, payData } from "../pay";
import { plan, sharesOf, type Mode, type Row } from "../allocate";
import { sendMessage } from "../send-message";
import { friendly } from "../errors";

/**
 * Send (the individual's twin of the Merchant Portal): say who gets what in plain words, check the exact
 * amounts, send it in one payment.
 *   1 Say it   — one sentence or a list; the assistant turns it into rows (or add people yourself)
 *   2 Check it — every person, their exact amount and share, worked out by plain arithmetic (allocate.ts);
 *                anything unclear is asked, nothing is sent until it adds up
 *   3 Send     — one confirmation pays everyone at once through WeepPay; it lands in full or not at all
 *   4 Receipt  — what each person actually received, read from the transaction on-chain
 * People can be reached by email (they open it by signing in with that email), by wallet address, or (on Sepolia)
 * by ENS name. One settlement, step by step:
 *   Resolve  — ENS names resolve live to their wallets, and each name's payment preference (ENSIP-31) is checked
 *              against this payout's token and chain; a name that prefers something else needs the sender's OK
 *   Fund     — short of the payout token? Uniswap quotes the exact shortfall from an asset the payer holds; the payer
 *              signs the swap, and the payout unlocks only once the swapped balance is confirmed
 *   Allocate, Approve, Settle — exact cents, the sender's approval, one WeepPay transaction
 *   Receipt  — names, the funding swap and the payout, together
 */
type Stage = "say" | "check" | "done";
type Phase = "idle" | "signin" | "gas" | "lookup" | "resolving" | "minting" | "quoting" | "permit" | "swapping" | "approve" | "confirm" | "sending" | "pending";
type Person = Row & { key: number };

const EASE = [0.2, 0.8, 0.2, 1] as const;
const FACES = ["/hero/barista.jpg", "/hero/chefs.jpg", "/hero/bartender.jpg"];
const ONE = BigInt(10) ** BigInt(DECIMALS);
const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
const isWallet = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s.trim());
const isName = (s: string) => NET.ens && isEnsName(s);
const reachable = (s: string) => isEmail(s) || isWallet(s) || isName(s);
/** An amount in a token's base units, for people: "0.0123 ETH". */
const tokenAmount = (units: string | undefined, decimals: number, symbol: string) => {
  if (!units) return `— ${symbol}`;
  const n = Number(BigInt(units)) / 10 ** decimals;
  return `${n.toLocaleString("en-US", { maximumFractionDigits: n < 1 ? 6 : 4 })} ${symbol}`;
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/**
 * Uniswap's routeString in plain words. It reads like "[V3] 100.00% = WETH -- 0.3% [0x…] --> USDC" or
 * "[v4] 100.00% = [1%] [200] [0x…] 0x…": the protocol version and each pool's fee tier are what a payer can use.
 */
const routeLabel = (route: string | undefined, from: string) => {
  const versions = [...new Set([...(route ?? "").matchAll(/\[(v[234])\]/gi)].map((m) => m[1].toLowerCase()))];
  const tiers = [...(route ?? "").matchAll(/(?:\[|-- )(\d+(?:\.\d+)?%)(?:\]| \[)/g)].map((m) => m[1]);
  const via = versions.length ? `Uniswap ${versions.join(" + ")}` : "Uniswap";
  const pools = tiers.length === 1 ? `, ${tiers[0]} pool` : tiers.length > 1 ? `, ${tiers.length} pools` : "";
  return `${from} → ${NET.token.symbol} on ${via}${pools}`;
};
const cash = (u: bigint) => money(Number((u * BigInt(100)) / ONE));
const pct = (n: number) => (n >= 99.95 ? "100%" : n < 0.05 ? "0%" : `${n < 10 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n)}%`);
const initials = (n: string) => n.replace(/@.*/, "").trim().split(/[\s._-]+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
const rejected = (e: unknown) => /reject|denied|cancel/i.test(String((e as { message?: string })?.message ?? e)) || (e as { code?: number })?.code === 4001;
let nextKey = 1;
const person = (r: Partial<Row> = {}): Person => ({ key: nextKey++, name: r.name ?? "", contact: r.contact ?? "", mode: r.mode ?? "equal", value: r.value ?? 0 });

const READ_ERRORS: Record<string, string> = {
  "not-configured": "Reading sentences isn't switched on here yet. Add the people yourself instead.",
  "ai-failed": "Couldn't read that just now. Try again, or add the people yourself.",
  "too-long": "That's a lot of text. Keep it shorter, or add the people yourself.",
  empty: "Write who you're paying first.",
};
const MODES: { id: Mode; label: string }[] = [{ id: "equal", label: "Equal" }, { id: "percent", label: "%" }, { id: "fixed", label: "$" }];

export default function SendFlow() {
  const reduce = useReducedMotion();
  const wallet = useWallet();
  const address = wallet.address;
  const [stage, setStage] = useState<Stage>("say");
  const [text, setText] = useState("");
  // Anything typed in the first moment of a slow load, before the page took over, is kept and counted.
  const say = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const typed = say.current?.value ?? "";
    if (!typed) return;
    const t = setTimeout(() => setText((v) => v || typed), 0);
    return () => clearTimeout(t);
  }, []);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [total, setTotal] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [questions, setQuestions] = useState<string[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [resolved, setResolved] = useState<Record<string, string>>({}); // email → wallet
  const [receipt, setReceipt] = useState<{ hash: string; totalCents: number; lines: { name: string; ens?: string | null; wallet: string; cents: number }[]; moved: Moved[]; swap?: string | null } | null>(null);
  const [pendingHash, setPendingHash] = useState<string | null>(null);
  // Weep's fee on payments, read from WeepPay: shown before signing, paid on top, so everyone gets 100%
  const [fee, setFee] = useState<Fee | null>(null);
  useEffect(() => { readFee(PAY).then(setFee).catch(() => {}); }, []);
  // The token this WeepPay settles in, fixed at deployment: every payout and every swap must end in exactly it
  const [payToken, setPayToken] = useState<string | null>(null);
  useEffect(() => { settlementToken(PAY).then(setPayToken).catch(() => {}); }, []);
  const [editing, setEditing] = useState<number | null>(null); // the contact being typed in shows in full
  // Resolve: each ENS name being paid, read live (its wallet and its ENSIP-31 payment preference)
  const [names, setNames] = useState<Record<string, Recipient | "loading" | "failed">>({});
  const [preferenceOk, setPreferenceOk] = useState<Record<string, boolean>>({});
  // Who settles: the agent's own ENS identity (ENSIP-25/26/28), read once
  const [agent, setAgent] = useState<AgentProfile | null>(null);
  useEffect(() => { if (NET.ens && AGENT_NAME) readAgent(AGENT_NAME).then(setAgent).catch(() => {}); }, []);
  // Fund: a payer short of the payout token swaps for exactly the shortfall through Uniswap
  const [fundFrom, setFundFrom] = useState(FUND_TOKENS[0]);
  const [fundState, setFund] = useState<{ key: string; need: bigint; short: bigint; quote: FundQuote | null; error: string | null; lack?: string | null } | null>(null);
  // A quote is good for QUOTE_TTL_MS: a clock for the countdown while one is on screen
  const [now, setNow] = useState(() => Date.now());
  const [swapHash, setSwapHash] = useState<string | null>(null);
  // The payout runs right after the swap in the same handler, before React re-renders, so it reads the swap from here
  const swapRef = useRef<string | null>(null);
  const totalRef = useRef<HTMLInputElement>(null);

  // Someone's own link (/send?to=…&name=…) opens straight on paying them.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const to = q.get("to")?.trim() ?? "";
    if (!isEmail(to) && !isWallet(to) && !isName(to)) return;
    const name = (q.get("name") ?? "").trim().slice(0, 40) || (isEmail(to) ? to.split("@")[0] : isName(to) ? to.split(".")[0] : short(to));
    const t = setTimeout(() => {
      setPeople([person({ name, contact: to })]);
      setStage("check");
      setTimeout(() => totalRef.current?.focus(), 350);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  const rows = useMemo(() => people.map(({ name, contact, mode, value }) => ({ name: name.trim(), contact: contact.trim(), mode, value })), [people]);
  const ensNames = useMemo(() => [...new Set(rows.map((r) => r.contact.toLowerCase()).filter(isName))], [rows]);
  useEffect(() => {
    const todo = ensNames.filter((n) => !names[n]);
    if (!todo.length) return;
    const t = setTimeout(() => {
      setNames((m) => ({ ...m, ...Object.fromEntries(todo.map((n) => [n, "loading" as const])) }));
      for (const n of todo) resolveRecipient(n).then((r) => setNames((m) => ({ ...m, [n]: r }))).catch(() => setNames((m) => ({ ...m, [n]: "failed" })));
    }, 350);
    return () => clearTimeout(t);
  }, [ensNames, names]);
  /** A resolved ENS recipient, or null while it's still resolving or didn't resolve. */
  const recipientOf = (contact: string) => { const v = names[contact.toLowerCase()]; return v && typeof v === "object" ? v : null; };
  const nameIssue = (() => {
    for (const r of rows) {
      if (!isName(r.contact)) continue;
      const v = names[r.contact.toLowerCase()];
      if (!v || v === "loading") return { kind: "wait" as const, text: "Resolving ENS names…" };
      if (v === "failed" || !v.address) return { kind: "bad" as const, text: `${r.contact.toLowerCase()} doesn't point to a wallet on ${NET.name}.` };
    }
    const off = rows.map((r) => recipientOf(r.contact)).find((v) => v && v.fit === "prefers-other" && !preferenceOk[v.name]);
    if (off) return { kind: "pref" as const, text: `${off.name} prefers ${off.preference?.[0] ? describeAsset(off.preference[0]) : "another asset"}. Confirm next to their name to pay in ${NET.token.symbol} on ${NET.name}.` };
    return null;
  })();
  /** The wallet each row pays: from the email lookup, the ENS name, or the address typed in. */
  const walletOf = (contact: string, emails: Record<string, string>) =>
    isEmail(contact) ? emails[contact.toLowerCase()] : isName(contact) ? recipientOf(contact)?.address ?? "" : contact;
  const totalNum = total.trim() ? Number(total.replace(/[$,\s]/g, "")) : null;
  const p = useMemo(() => plan(totalNum !== null && Number.isFinite(totalNum) ? totalNum : null, rows), [rows, totalNum]);
  // A quote is for one exact payment: change the payment and it no longer applies
  const payKey = `${p.totalCents}|${rows.map((r) => `${r.contact}:${r.mode}:${r.value}`).join(",")}`;
  const fund = fundState && fundState.key === payKey ? fundState : null;
  const shares = sharesOf(p);
  const unreachable = rows.findIndex((r) => !reachable(r.contact));
  const unnamed = rows.findIndex((r) => !r.name);
  const issue = p.issue ?? (unnamed >= 0 ? "Give everyone a name." : unreachable >= 0 ? `Add an email${NET.ens ? ", ENS name" : ""} or wallet for ${rows[unreachable].name}.` : rows.length > MAX_RECIPIENTS ? `Up to ${MAX_RECIPIENTS} people per payment.` : nameIssue ? nameIssue.text : null);
  const ready = !issue && questions.length === 0;
  // Unfinished (nothing to fix yet: a total, a name or a contact still to type) is said once, on the button.
  // A real problem (amounts over the total, percentages over 100%, money left unassigned) gets the amber line.
  const unfinished = !rows.length || unnamed >= 0 || unreachable >= 0 || nameIssue?.kind === "wait" || Boolean(p.issue?.startsWith("Enter how much")) || p.issue === "Add someone to pay.";
  const busy = phase !== "idle" && phase !== "pending";
  /** A transfer to Weep's fee recipient, as recorded in the transaction (not a payment to a person). */
  const isFee = (m: Moved) => Boolean(fee && m.to.toLowerCase() === fee.recipient);

  const edit = (key: number, patch: Partial<Row>) => setPeople((list) => list.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  // A new row takes the cursor at once, so the next thing typed is that person's name
  const add = () => {
    const next = person();
    setPeople((list) => [...list, next]);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector<HTMLInputElement>(`[data-row="${next.key}"] .i-name`);
      el?.focus();
      el?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    }));
  };
  const remove = (key: number) => setPeople((list) => list.filter((x) => x.key !== key));

  const read = async () => {
    setReadError(null);
    setReading(true);
    try {
      const res = await fetch("/api/send/parse", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      const data = await res.json();
      if (!res.ok) { setReadError(READ_ERRORS[data.error] ?? READ_ERRORS["ai-failed"]); return; }
      setPeople((data.rows as Row[]).map((r) => person(r)));
      setTotal(data.total > 0 ? String(data.total) : "");
      setQuestions(data.questions ?? []);
      setStage("check");
    } catch {
      setReadError(READ_ERRORS["ai-failed"]);
    } finally {
      setReading(false);
    }
  };
  const byHand = () => { setPeople((list) => (list.length ? list : [person(), person()])); setQuestions([]); setStage("check"); };

  /** The wallets behind the emails being paid (made for new people), approved by one signature. */
  const walletsFor = useCallback(async (emails: string[]) => {
    const missing = emails.filter((e) => !resolved[e]);
    if (!missing.length) return resolved;
    setPhase("lookup");
    const issuedAt = new Date().toISOString();
    const signature = await wallet.sign!(sendMessage(missing, issuedAt));
    const res = await fetch("/api/send/wallets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ emails: missing, issuedAt, signer: wallet.address, signature }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error === "not-configured" ? "Paying by email isn't switched on here yet. Use wallet addresses." : "Couldn't reach those emails just now. Nothing was sent.");
    const next = { ...resolved };
    for (const w of data.wallets as { email: string; wallet: string | null }[]) if (w.wallet) next[w.email] = w.wallet;
    setResolved(next);
    if (missing.some((e) => !next[e])) throw new Error("Couldn't reach every email just now. Nothing was sent.");
    return next;
  }, [resolved, wallet]);

  /** The whole payment: reach emails, top up test dollars if short, allow exactly the total, pay everyone at once. */
  const send = async () => {
    setMessage(null);
    if (!address || !wallet.send || !wallet.sign) { setPhase("signin"); requestConnect(); return; }
    if (!wallet.onMonad) { setMessage(`Your wallet is on another network. Switch to ${NET.name} at the top, then send.`); return; }
    try {
      setPhase("gas");
      if (!(await ensureGas(wallet))) { setPhase("idle"); window.open(FAUCET, "_blank", "noopener"); setMessage(`Sending needs a little ${NET.chain.nativeCurrency.symbol} for the network fee. Get some free from the faucet, then send.`); return; }
      const emails = [...new Set(rows.filter((r) => isEmail(r.contact)).map((r) => r.contact.toLowerCase()))];
      const map = emails.length ? await walletsFor(emails) : resolved;
      // Resolve again right before paying: if a name now points somewhere else, stop and show it
      if (ensNames.length) {
        setPhase("resolving");
        const fresh = await Promise.all(ensNames.map((n) => resolveRecipient(n)));
        const moved = fresh.find((f) => f.address?.toLowerCase() !== recipientOf(f.name)?.address?.toLowerCase());
        if (moved) { setNames((m) => ({ ...m, ...Object.fromEntries(fresh.map((f) => [f.name, f])) })); throw new Error(`${moved.name} now points to a different wallet. Check it, then send again. Nothing was sent.`); }
      }
      const lines = rows.map((r, i) => ({ name: r.name, ens: isName(r.contact) ? r.contact.toLowerCase() : null, wallet: walletOf(r.contact, map), cents: p.cents[i] }));
      const amounts = lines.map((l) => BigInt(l.cents) * CENT);
      if (!fee) throw new Error("Still reading Weep's fee. Try again in a moment. Nothing was sent.");
      const feeUnits = feeOn(BigInt(p.totalCents) * CENT, fee);
      const need = BigInt(p.totalCents) * CENT + feeUnits; // everyone's amounts, plus Weep's fee on top

      if (payToken && payToken !== AUSD.toLowerCase()) throw new Error(`This deployment's WeepPay settles in a different token from ${NET.token.symbol}. Nothing was sent.`);
      const balance = await ausdBalance(address);
      if (balance < need) {
        if (NET.token.mintable) {
          setPhase("minting");
          const top = BigInt(Math.max(100, Math.ceil(p.totalCents / 100) + 1)) * ONE;
          const minted = await wallet.send({ to: AUSD, data: mintData(address, top) });
          if (!(await waitForReceipt(minted))) throw new Error("Couldn't add test dollars. Nothing was sent.");
        } else if (NET.uniswap) {
          // Fund first: quote the exact shortfall, and let the payer review it before anything is signed
          await prepareFund(need, need - balance);
          return;
        } else throw new Error(`You need ${cash(need - balance)} more ${NET.token.symbol}. Nothing was sent.`);
      }
      if ((await ausdAllowance(address, PAY)) < need) {
        setPhase("approve");
        const ok = await wallet.send({ to: AUSD, data: approveData(PAY, need) });
        if (!(await waitForReceipt(ok))) throw new Error("Couldn't allow the payment. Nothing was sent.");
      }
      setPhase("confirm");
      const hash = await wallet.send({ to: PAY, data: payData(lines.map((l) => l.wallet), amounts, feeUnits) });
      setPhase("sending");
      let ok: boolean;
      try { ok = await waitForReceipt(hash); } catch { setPendingHash(hash); setPhase("pending"); return; }
      if (!ok) throw new Error("The network turned the payment down (the fee may have changed). Nothing was sent.");
      const moved = await transfersIn(hash, address).catch(() => [] as Moved[]);
      setReceipt({ hash, totalCents: p.totalCents, lines, moved, swap: swapRef.current ?? swapHash });
      setPhase("idle");
      setStage("done");
      try { navigator.vibrate?.([12, 60, 12]); } catch {}
    } catch (e) {
      setPhase("idle");
      setMessage(rejected(e) ? "Cancelled. Nothing was sent." : friendly(e, "Something went wrong. Nothing was sent."));
    }
  };

  // Pressed Send before signing in: carry on by itself once the sign-in lands; stand down if it's closed.
  useEffect(() => {
    if (phase !== "signin" || !address || !wallet.send) return;
    const t = setTimeout(() => { send(); }, 450);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per sign-in
  }, [phase, address, wallet.send]);
  useEffect(() => {
    if (phase !== "signin") return;
    const onClosed = () => setTimeout(() => setPhase((was) => (was === "signin" && !document.querySelector(".btn-account") ? "idle" : was)), 1500);
    window.addEventListener("weep:connect-closed", onClosed);
    return () => window.removeEventListener("weep:connect-closed", onClosed);
  }, [phase]);

  useEffect(() => {
    if (!fund?.quote) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [fund?.quote]);

  /** Can the payer cover this quote: the asset going in (at most what the quote allows), and gas for the swap and the payout. */
  async function fundLack(q: FundQuote, from: FundToken): Promise<string | null> {
    if (!address) return null;
    const max = BigInt(q.quote.input?.maximumAmount ?? q.quote.input?.amount ?? "0");
    const native = from.address === NATIVE;
    const have = native ? await monBalance(address) : await tokenBalance(from.address, address);
    const fees = native ? await feeBudget(people.length) : BigInt(0);
    if (have >= max + fees) return null;
    return native
      ? `This swap needs up to ${tokenAmount(max.toString(), from.decimals, from.symbol)}, plus about ${tokenAmount(fees.toString(), from.decimals, from.symbol)} for the swap and payout network fees. Your wallet has ${tokenAmount(have.toString(), from.decimals, from.symbol)}.`
      : `This swap needs up to ${tokenAmount(max.toString(), from.decimals, from.symbol)}. Your wallet has ${tokenAmount(have.toString(), from.decimals, from.symbol)}.`;
  }

  /** Fund, step 1: quote exactly the shortfall (EXACT_OUTPUT of the payout token) from the chosen asset. */
  async function prepareFund(need: bigint, short: bigint, from = fundFrom) {
    setFund({ key: payKey, need, short, quote: null, error: null });
    if (!address) return;
    setPhase("quoting");
    try {
      const quote = await getQuote(address, from.address, short.toString());
      const lack = await fundLack(quote, from).catch(() => null);
      setNow(Date.now());
      setFund({ key: payKey, need, short, quote, error: null, lack });
    } catch (e) {
      setFund({ key: payKey, need, short, quote: null, error: friendly(e, "Uniswap couldn't quote this just now. Try again.") });
    } finally {
      setPhase("idle");
    }
  }

  /**
   * Fund, step 2, once the payer has reviewed the quote: Permit2 approval if the asset needs it, the permit
   * signature if the quote asks for one, the swap itself, then a balance check. Only when the swapped balance
   * covers every share plus Weep's fee does the payout carry on, as its own transaction.
   */
  const runFund = async () => {
    if (!fund || !address || !wallet.send || !wallet.signTyped) return;
    setMessage(null);
    try {
      let q = fund.quote;
      const requote = async () => {
        setPhase("quoting");
        const fresh = await getQuote(address, fundFrom.address, fund.short.toString());
        setNow(Date.now());
        setFund((f) => (f ? { ...f, quote: fresh, error: null } : f));
        return fresh;
      };
      if (!q || Date.now() - q.receivedAt > QUOTE_TTL_MS) q = await requote();
      // Approval first (Permit2, once per token), then a fresh quote: the swap must be built from a quote taken
      // after the approval landed, or Uniswap no longer recognises it
      if (fundFrom.address !== NATIVE) {
        const max = q.quote.input?.maximumAmount ?? q.quote.input?.amount ?? "0";
        const { approval } = await checkApproval(address, fundFrom.address, max);
        if (approval) {
          if (!isPermit2Approval(approval, fundFrom.address)) throw new Error("Uniswap returned an approval Weep can't verify. Nothing was approved.");
          setPhase("approve");
          const h = await wallet.send({ to: approval.to, data: approval.data });
          if (!(await waitForReceipt(h))) throw new Error("The Permit2 approval didn't go through. Nothing was swapped.");
          q = await requote();
        }
      }
      const lack = await fundLack(q, fundFrom);
      if (lack) { setFund((f) => (f ? { ...f, quote: q, lack } : f)); throw new Error(`${lack} Nothing was swapped.`); }
      if (q.routing !== "CLASSIC") throw new Error("Uniswap offered a route Weep doesn't use on this network. Refresh the quote.");
      let signature: string | undefined;
      if (q.permitData) {
        setPhase("permit");
        const pd = q.permitData;
        const primaryType = Object.keys(pd.types).find((k) => k.startsWith("Permit") && k !== "PermitDetails") ?? "PermitSingle";
        signature = await wallet.signTyped({ domain: pd.domain, types: pd.types, primaryType, message: pd.values });
      }
      const swap = !q.permitData && q.swapTransaction ? q.swapTransaction : (await buildSwap(q.quote, q.permitData, signature)).swap;
      if (!swap?.data || swap.data === "0x" || Number(swap.chainId ?? NET.chain.id) !== NET.chain.id) throw new Error("Uniswap returned a transaction Weep can't use. Nothing was swapped.");
      // The swap may only go to Uniswap's router, and only carries ETH when ETH is what's being swapped
      if (swap.to.toLowerCase() !== UNIVERSAL_ROUTER.toLowerCase() || (fundFrom.address !== NATIVE && BigInt(swap.value || "0") > BigInt(0)))
        throw new Error("Uniswap returned a swap Weep can't verify. Nothing was swapped.");
      setPhase("swapping");
      const h = await wallet.send({ to: swap.to, data: swap.data, value: swap.value ? BigInt(swap.value) : undefined });
      if (!(await waitForReceipt(h))) throw new Error("The swap didn't go through. Nothing was paid.");
      swapRef.current = h;
      setSwapHash(h);
      // Verify before settling: the swapped balance must cover every share plus Weep's fee
      // The RPC can answer from a node a block behind the receipt, so give the balance a few seconds to catch up
      let held = await ausdBalance(address);
      for (let i = 0; i < 10 && held < fund.need; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        held = await ausdBalance(address);
      }
      if (held < fund.need) throw new Error(`The swap confirmed, but you're still short of ${feeDollars(fund.need)} ${NET.token.symbol}. What you swapped is in your wallet. Nothing was paid.`);
      setFund(null);
      setPhase("idle");
      await send();
    } catch (e) {
      setPhase("idle");
      setMessage(rejected(e) ? "Cancelled. Nothing was paid." : friendly(e, "The swap didn't complete. Nothing was paid."));
    }
  };

  /** A payment still confirming: look again without sending anything new. */
  const checkPending = async () => {
    if (!pendingHash || !address) return;
    setPhase("sending");
    try {
      const ok = await waitForReceipt(pendingHash, 30000);
      if (!ok) { setPendingHash(null); setPhase("idle"); setMessage("The network turned the payment down. Nothing was sent."); return; }
      const moved = await transfersIn(pendingHash, address).catch(() => [] as Moved[]);
      const lines = rows.map((r, i) => ({ name: r.name, ens: isName(r.contact) ? r.contact.toLowerCase() : null, wallet: walletOf(r.contact, resolved), cents: p.cents[i] }));
      setReceipt({ hash: pendingHash, totalCents: p.totalCents, lines, moved, swap: swapRef.current ?? swapHash });
      setPendingHash(null);
      setPhase("idle");
      setStage("done");
    } catch { setPhase("pending"); }
  };

  const fade = { initial: { opacity: 0, y: reduce ? 0 : 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: reduce ? 0 : -8 }, transition: { duration: reduce ? 0 : 0.26, ease: EASE } };
  const label =
    phase === "signin" ? "Signing in" :
    phase === "gas" ? "Covering the network fee" :
    phase === "lookup" ? "Sign to reach their emails" :
    phase === "resolving" ? "Checking ENS names" :
    phase === "quoting" ? "Getting a Uniswap quote" :
    phase === "permit" ? "Sign the swap allowance" :
    phase === "swapping" ? "Swapping through Uniswap" :
    phase === "minting" ? "Adding test dollars" :
    phase === "approve" ? "Allow the payment in your wallet" :
    phase === "confirm" ? "Confirm in your wallet" :
    phase === "sending" ? "Sending" :
    phase === "pending" ? "Still confirming" :
    questions.length ? "Answer the questions above" :
    nameIssue && !p.issue && unnamed < 0 && unreachable < 0 ? (nameIssue.kind === "wait" ? "Resolving names" : nameIssue.kind === "bad" ? "Fix the ENS name" : "Confirm their preference") :
    fund ? "Fund it first" :
    issue ? (!rows.length ? "Add someone to pay" : p.issue?.startsWith("Enter how much") ? "Enter the total" : unnamed >= 0 && !p.issue ? "Name everyone" : unreachable >= 0 && !p.issue ? "Add their email or wallet" : "Fix the amounts") :
    !address ? `Sign in to send ${money(p.totalCents)}` :
    `Send ${money(p.totalCents)}`;
  const count = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

  return (
    <div className="pay m-wide">
      <AnimatePresence mode="wait" initial={false}>
        {/* 1 · Say it */}
        {stage === "say" && (
          <motion.div key="say" className="pay-card" {...fade}>
            <header className="pay-to">
              <span className="pay-faces" aria-hidden>
                {FACES.map((src) => <span key={src} className="pay-face"><Image src={src} alt="" fill sizes="32px" priority /></span>)}
              </span>
              <span className="pay-to-text">
                <span className="pay-to-name">Send</span>
                <span className="pay-status"><span className="pay-live" aria-hidden />One payment, everyone at once</span>
              </span>
            </header>
            <h1 className="m-ask">Who are you paying?</h1>
            <div className={`m-composer${reading ? " is-busy" : ""}`}>
              <label className="sr-only" htmlFor="s-text">Who you&apos;re paying, and how much</label>
              <textarea ref={say} id="s-text" className="m-input" rows={5} value={text} maxLength={6000} disabled={reading}
                placeholder={NET.ens ? "$60 to Sam, Ama and Kai. Sam gets half.\nsam.eth, ama@mail.com, kai.eth" : "$60 to Sam, Ama and Kai. Sam gets half.\nsam@mail.com, ama@mail.com, kai@mail.com"}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) read(); }} />
              <button type="button" className="m-send" onClick={read} disabled={!text.trim() || reading} aria-label="Read it">
                {reading ? <span className="m-spin" aria-hidden /> : <ArrowUp size={18} strokeWidth={2.5} aria-hidden />}
              </button>
            </div>
            {readError ? <p className="m-error" role="alert">{readError}</p> : <p className="m-quiet">{reading ? "Reading it…" : "You'll see every amount before anything is sent."}</p>}
            <button type="button" className="m-text-btn i-byhand" onClick={byHand}>Or add people yourself</button>
          </motion.div>
        )}

        {/* 2 · Check it: the exact payment, editable */}
        {stage === "check" && (
          <motion.div key="check" className="pay-card is-check" {...fade}>
            <header className="pay-to">
              <button type="button" className="m-back" onClick={() => setStage("say")} aria-label="Back" disabled={busy}><ChevronLeft size={18} /></button>
              <span className="pay-to-text">
                <span className="pay-to-name">Check it</span>
                <span className="pay-status"><span className="pay-live" aria-hidden />{rows.length ? `${count(rows.length)}${p.totalCents ? ` · ${money(p.totalCents)}` : ""}` : "Nobody yet"}</span>
              </span>
            </header>
            {NET.ens && AGENT_NAME && (
              <Link href="/agent" className="i-agent">
                <span className="i-agent-label">Settled by</span> <b>{AGENT_NAME}</b>
                {agent ? (agent.registry.ok ? <span className="is-ok"><BadgeCheck size={13} aria-hidden /> Verified agent</span> : <span className="is-quiet">identity not verified</span>) : <span className="is-quiet">checking…</span>}
                <ArrowUpRight size={13} className="i-agent-go" aria-hidden />
              </Link>
            )}

            {questions.length > 0 && (
              <div className="i-questions" role="status">
                <p className="i-questions-head">Before you send</p>
                <ul>{questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
                <button type="button" className="m-text-btn" onClick={() => setQuestions([])}>I&apos;ve fixed it below</button>
              </div>
            )}

            <label className="i-total">
              <span className="i-total-label">Total</span>
              <span className={total.trim() ? "i-total-field" : "i-total-field is-empty"}>
                <span aria-hidden>$</span>
                <input ref={totalRef} inputMode="decimal" value={total} style={{ width: `${Math.max(4, (total || (p.totalCents ? (p.totalCents / 100).toFixed(2) : "0.00")).length) + 0.5}ch` }} placeholder={p.totalCents && !total ? (p.totalCents / 100).toFixed(2) : "0.00"} disabled={busy}
                  onChange={(e) => setTotal(e.target.value.replace(/[^0-9.,]/g, ""))} aria-label="Total to send, in dollars" />
              </span>
            </label>

            <ul className="i-rows">
              {people.length > 0 && <li className="i-head" aria-hidden><span>{count(people.length)}</span><span>Gets</span></li>}
              <AnimatePresence initial={false}>
                {people.map((x, i) => {
                  const r = rows[i];
                  const bad = r.contact && !reachable(r.contact);
                  return (
                    <motion.li key={x.key} data-row={x.key} className="i-row" layout={reduce ? false : "position"} initial={{ opacity: 0, y: reduce ? 0 : 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: reduce ? 0 : 0.2, ease: EASE }}>
                      <span className={x.name || x.contact ? "i-avatar" : "i-avatar is-empty"} aria-hidden>{x.name || x.contact ? initials(x.name || x.contact) : i + 1}</span>
                      <span className="i-who">
                        <input className="i-name" value={x.name} placeholder="Name" maxLength={40} disabled={busy} aria-label={`Person ${i + 1} name`} onChange={(e) => edit(x.key, { name: e.target.value })} />
                        <input className={`i-contact${bad || (!r.contact && r.name) ? " is-missing" : ""}`} placeholder={NET.ens ? "Email, name.eth or 0x…" : "Email or wallet 0x…"} disabled={busy} aria-label={`${x.name || `Person ${i + 1}`}: ${NET.ens ? "email, ENS name or wallet" : "email or wallet"}`}
                          value={editing !== x.key && isWallet(x.contact) ? short(x.contact.trim()) : x.contact} title={x.contact || undefined}
                          onFocus={() => setEditing(x.key)} onBlur={() => setEditing(null)}
                          inputMode="email" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => edit(x.key, { contact: e.target.value })} />
                        {isName(r.contact) && (() => {
                          const v = names[r.contact.toLowerCase()];
                          if (!v || v === "loading") return <span className="i-ens is-wait"><span className="i-ens-dot" aria-hidden /> Resolving on ENS…</span>;
                          if (v === "failed" || !v.address) return <span className="i-ens is-bad"><TriangleAlert size={12} aria-hidden /> No wallet set for this name</span>;
                          const where = <a href={`${EXPLORER}/address/${v.address}`} target="_blank" rel="noreferrer">{short(v.address)}</a>;
                          if (v.fit === "accepts") return <span className="i-ens is-ok"><BadgeCheck size={12} aria-hidden /> {where} <span className="i-ens-note">takes {NET.token.symbol}{v.rank === 1 ? ", first choice" : ` (choice ${v.rank})`}</span></span>;
                          if (v.fit === "no-preference") return <span className="i-ens is-ok"><BadgeCheck size={12} aria-hidden /> {where} <span className="i-ens-note">no payment preference set</span></span>;
                          return (
                            <span className={`i-ens ${preferenceOk[v.name] ? "is-ok" : "is-warn"}`}>
                              <TriangleAlert size={12} aria-hidden /> {where} <span className="i-ens-note">prefers {v.preference?.[0] ? describeAsset(v.preference[0]) : "another asset"}</span>
                              {!preferenceOk[v.name] && <button type="button" className="i-ens-ok" disabled={busy} onClick={() => setPreferenceOk((m) => ({ ...m, [v.name]: true }))}>Pay in {NET.token.symbol} anyway</button>}
                            </span>
                          );
                        })()}
                      </span>
                      <span className="i-rule">
                        <span className="i-modes" role="radiogroup" aria-label={`How ${x.name || "this person"}'s part is set`}>
                          {MODES.map((m) => (
                            <button key={m.id} type="button" role="radio" aria-checked={x.mode === m.id} className="i-mode" disabled={busy}
                              onClick={() => edit(x.key, { mode: m.id, value: m.id === x.mode ? x.value : m.id === "equal" ? 0 : m.id === "percent" ? Math.round(shares[i] || 0) : (p.cents[i] || 0) / 100 })}>{m.label}</button>
                          ))}
                        </span>
                        {x.mode !== "equal" && (
                          <input className="i-value" inputMode="decimal" value={x.value ? String(x.value) : ""} placeholder={x.mode === "percent" ? "%" : "$"} disabled={busy}
                            aria-label={x.mode === "percent" ? `${x.name}'s percent` : `${x.name}'s amount in dollars`}
                            onChange={(e) => edit(x.key, { value: Number(e.target.value.replace(/[^0-9.]/g, "")) || 0 })} />
                        )}
                      </span>
                      <span className="i-amount">
                        <b className={p.cents[i] > 0 ? undefined : "is-empty"}>{money(p.cents[i] > 0 ? p.cents[i] : 0)}</b>
                        <small>{p.cents[i] > 0 ? pct(shares[i]) : ""}{p.extraCents.includes(i) ? " · +1¢" : ""}</small>
                      </span>
                      <button type="button" className="m-remove" aria-label={`Remove ${x.name || `person ${i + 1}`}`} disabled={busy} onClick={() => remove(x.key)}><X size={14} /></button>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
            {people.length < MAX_RECIPIENTS && <button type="button" className="m-text-btn m-add i-add" onClick={add} disabled={busy}><Plus size={14} aria-hidden /> Add someone</button>}

            {!(issue && unfinished) && (
            <div className={`i-bill${issue ? " is-off" : ""}`} role="status">
              {issue ? (
                <p className="i-bill-issue"><TriangleAlert size={14} aria-hidden /> <span>{issue}</span></p>
              ) : (
                <>
                  <dl className="i-bill-lines">
                    <div><dt>{rows.length === 1 ? `${rows[0].name || "They"} receives` : `${count(rows.length)} receive`}</dt><dd>{money(p.totalCents)}</dd></div>
                    {fee
                      ? <div><dt>Weep fee <span className="i-bill-soft">{feeRate(fee)}, on top</span></dt><dd>{feeDollars(feeOn(BigInt(p.totalCents) * CENT, fee))}</dd></div>
                      : <div><dt>Weep fee <span className="i-bill-soft">on top</span></dt><dd className="i-bill-soft">reading…</dd></div>}
                    <div className="is-total"><dt>You pay</dt><dd>{fee ? feeDollars(BigInt(p.totalCents) * CENT + feeOn(BigInt(p.totalCents) * CENT, fee)) : money(p.totalCents)}</dd></div>
                  </dl>
                  <p className="i-bill-note">
                    <Check size={13} strokeWidth={2.5} aria-hidden />
                    <span>
                      Adds up to the cent. Everyone gets their full amount, in one payment.
                      {p.extraCents.length ? ` ${p.extraCents.length === 1 ? "One person gets" : `${p.extraCents.length} people get`} 1¢ more so it's exact.` : ""}
                      {fee && provenAccount(agent, fee.recipient) ? <> The fee goes to {AGENT_NAME}&apos;s proven account.</> : null}
                    </span>
                  </p>
                </>
              )}
            </div>
            )}

            {fund && (
              <section className="i-fund" aria-label="Fund this payout through Uniswap">
                <p className="i-fund-head"><Repeat size={14} aria-hidden /> Fund it through Uniswap</p>
                <p className="i-fund-text">This payout needs {feeDollars(fund.need)} {NET.token.symbol} (everyone&apos;s amounts plus Weep&apos;s fee) and your wallet has {feeDollars(fund.need - fund.short)}. Swap for exactly the {feeDollars(fund.short)} missing, then the payout goes out.</p>
                {FUND_TOKENS.length > 1 && (
                  <label className="i-fund-from">Pay with
                    <select value={fundFrom.address} disabled={busy} onChange={(e) => { const t = FUND_TOKENS.find((f) => f.address === e.target.value) ?? FUND_TOKENS[0]; setFundFrom(t); prepareFund(fund.need, fund.short, t); }}>
                      {FUND_TOKENS.map((t) => <option key={t.address} value={t.address}>{t.symbol}</option>)}
                    </select>
                  </label>
                )}
                {fund.quote && (
                  <dl className="i-fund-quote">
                    <div><dt>You pay</dt><dd>{tokenAmount(fund.quote.quote.input?.amount, fundFrom.decimals, fundFrom.symbol)}{fund.quote.quote.input?.maximumAmount ? <small> at most {tokenAmount(fund.quote.quote.input.maximumAmount, fundFrom.decimals, fundFrom.symbol)}</small> : null}</dd></div>
                    <div><dt>You get</dt><dd>{tokenAmount(fund.quote.quote.output?.amount, DECIMALS, NET.token.symbol)}</dd></div>
                    {typeof fund.quote.quote.priceImpact === "number" && <div><dt>Price impact</dt><dd>{fund.quote.quote.priceImpact.toFixed(2)}%</dd></div>}
                    {fund.quote.quote.slippage !== undefined && <div><dt>Slippage</dt><dd>{String(fund.quote.quote.slippage)}%</dd></div>}
                    {fund.quote.quote.gasFeeUSD && <div><dt>Network fee</dt><dd>${Number(fund.quote.quote.gasFeeUSD).toFixed(2)}</dd></div>}
                    <div><dt>Route</dt><dd>{routeLabel(fund.quote.quote.routeString, fundFrom.symbol)}</dd></div>
                  </dl>
                )}
                {fund.quote && (() => {
                  const left = Math.ceil((fund.quote.receivedAt + QUOTE_TTL_MS - now) / 1000);
                  return <p className={`i-fund-ttl${left <= 0 ? " is-expired" : ""}`} aria-live="off">{left > 0 ? `Quote good for ${left}s` : "Quote expired: swapping gets a fresh one first, for you to check"}</p>;
                })()}
                {fund.lack && <p className="m-warn" role="alert">{fund.lack}</p>}
                {fund.error && <p className="m-error" role="alert">{fund.error}</p>}
                <div className="i-fund-actions">
                  <button type="button" className="btn-connect" onClick={runFund} disabled={busy || !fund.quote || Boolean(fund.lack)}>
                    {phase === "quoting" ? "Getting a quote…" : phase === "approve" ? "Allow it in your wallet" : phase === "permit" ? "Sign the allowance" : phase === "swapping" ? "Swapping…" : `Swap for ${feeDollars(fund.short)} ${NET.token.symbol}`}
                  </button>
                  <button type="button" className="m-text-btn" onClick={() => prepareFund(fund.need, fund.short)} disabled={busy}>Refresh quote</button>
                  <button type="button" className="m-text-btn" onClick={() => setFund(null)} disabled={busy}>Cancel</button>
                </div>
                <p className="m-quiet">Two transactions, each signed in your wallet: the swap, then the payout. The payout only goes out once the swap has landed.</p>
              </section>
            )}

            <button type="button" className={`pay-send${busy ? " is-busy" : ""}`} onClick={phase === "pending" ? checkPending : send} disabled={(!ready && phase !== "pending") || busy || Boolean(fund)} aria-busy={busy || undefined}>
              <span className="pay-send-progress" aria-hidden />
              <motion.span className="pay-send-fill" aria-hidden initial={false}
                animate={{ scaleX: phase === "sending" ? 0.92 : phase === "confirm" ? 0.6 : phase === "approve" || phase === "minting" ? 0.4 : phase === "lookup" ? 0.25 : phase === "gas" ? 0.15 : phase === "signin" ? 0.1 : 0 }}
                transition={{ duration: reduce ? 0 : phase === "sending" ? 2.6 : 0.4, ease: phase === "sending" ? [0.1, 0.6, 0.3, 1] : EASE }} />
              <span className="pay-send-label">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span key={label} initial={{ y: reduce ? 0 : 14, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: reduce ? 0 : -14, opacity: 0 }} transition={{ duration: reduce ? 0 : 0.24, ease: EASE }}>
                    {label}{busy && <span className="pay-ellipsis" aria-hidden />}
                  </motion.span>
                </AnimatePresence>
              </span>
            </button>
            {swapHash && !fund && (
              <p className="i-fund-landed" role="status"><Check size={14} strokeWidth={3} aria-hidden /> <span>Swap confirmed. The {NET.token.symbol} is in your wallet, ready for the payout. <a href={`${EXPLORER}/tx/${swapHash}`} target="_blank" rel="noreferrer">View the swap</a></span></p>
            )}
            {phase === "pending" && pendingHash ? (
              <p className="m-warn" role="status">Sent, but {NET.name} hasn&apos;t confirmed it yet. It isn&apos;t complete until it confirms. <a href={`${EXPLORER}/tx/${pendingHash}`} target="_blank" rel="noreferrer">Track it</a> or tap to check again.</p>
            ) : message ? <p className="m-error" role="alert">{message}</p> : null}
          </motion.div>
        )}

        {/* 4 · Receipt: what each person actually received, from the transaction itself */}
        {stage === "done" && receipt && (
          <motion.div key="done" className="pay-card pay-done" {...fade}>
            <svg className="pay-check" viewBox="0 0 64 64" aria-hidden>
              <motion.circle cx="32" cy="32" r="29" initial={{ pathLength: reduce ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ duration: reduce ? 0 : 0.5, ease: EASE }} />
              <motion.path d="M20 33 l8 8 l16 -18" initial={{ pathLength: reduce ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ duration: reduce ? 0 : 0.35, delay: reduce ? 0 : 0.4, ease: EASE }} />
            </svg>
            <h1 className="pay-done-amount">{money(receipt.totalCents)} sent</h1>
            <p className="pay-done-sub">Confirmed on {NET.name}. This is what each person received:</p>
            <ul className="i-proof" aria-label="Confirmed transfers">
              {receipt.moved.filter((m) => !isFee(m)).map((m, i) => {
                const who = receipt.lines.find((l) => l.wallet?.toLowerCase() === m.to.toLowerCase());
                return (
                  <motion.li key={`${m.to}-${i}`} initial={{ opacity: 0, y: reduce ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduce ? 0 : 0.3, delay: reduce ? 0 : 0.45 + Math.min(i, 10) * 0.05, ease: EASE }}>
                    <span className="i-proof-check" aria-hidden><Check size={12} strokeWidth={3} /></span>
                    <span className="i-proof-name">{who?.name ?? short(m.to)}{who?.ens && <small className="i-proof-ens">{who.ens}</small>}</span>
                    <a className="i-proof-wallet" href={`${EXPLORER}/address/${m.to}`} target="_blank" rel="noreferrer">{short(m.to)}</a>
                    <span className="i-proof-amount">+{cash(m.units)}</span>
                  </motion.li>
                );
              })}
            </ul>
            <dl className="pay-receipt">
              <div><dt>Delivered</dt><dd>{cash(receipt.moved.filter((m) => !isFee(m)).reduce((a, m) => a + m.units, BigInt(0)))} of {money(receipt.totalCents)}</dd></div>
              <div><dt>Weep fee, paid on top</dt><dd>{receipt.moved.length ? feeDollars(receipt.moved.filter(isFee).reduce((a, m) => a + m.units, BigInt(0))) : "See receipt"}</dd></div>
              {receipt.swap && <div><dt>Funded through Uniswap</dt><dd><a href={`${EXPLORER}/tx/${receipt.swap}`} target="_blank" rel="noreferrer">{receipt.swap.slice(0, 6)}…{receipt.swap.slice(-4)} <ArrowUpRight size={14} aria-hidden /></a></dd></div>}
              {NET.ens && AGENT_NAME && <div><dt>Settled by</dt><dd><Link href="/agent">{AGENT_NAME}</Link></dd></div>}
              <div><dt>{receipt.swap ? "Payout" : "Receipt"}</dt><dd><a href={`${EXPLORER}/tx/${receipt.hash}`} target="_blank" rel="noreferrer">{receipt.hash.slice(0, 6)}…{receipt.hash.slice(-4)} <ArrowUpRight size={14} aria-hidden /></a></dd></div>
            </dl>
            {rows.some((r) => isEmail(r.contact)) && <p className="m-quiet">People paid by email open it in My money by signing in with that email.</p>}
            <button type="button" className="btn-connect pay-again" onClick={() => { setStage("check"); setReceipt(null); setSwapHash(null); swapRef.current = null; }}>Pay them again</button>
            <Link href="/money" className="m-text-btn m-link">See My money</Link>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
