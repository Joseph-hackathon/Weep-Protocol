"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, BadgeCheck, Search, TriangleAlert } from "lucide-react";
import { AGENT_ID, AGENT_NAME, IDENTITY_REGISTRY, describeAsset, isEnsName, readAgent, type AgentProfile } from "../ens";
import { PAY } from "../pay";
import { readFee, type Fee } from "../chain";
import { NET } from "../network";

/**
 * The settlement agent, as anyone can check it before money moves: every line below is read live from ENSv2 on
 * Sepolia (and the ERC-8004 registry), nothing is stored by Weep. Any other name can be looked up the same way.
 */
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const when = (s: number | null) => (s ? new Date(s * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "");

function Mark({ ok }: { ok: boolean }) {
  return ok ? <BadgeCheck size={14} className="ag-ok" aria-label="Verified" /> : <TriangleAlert size={14} className="ag-warn" aria-label="Not verified" />;
}

/** A record is written by whoever owns the name: only plain https links become clickable (never javascript:, data:, …). */
function safeLink(url: string): string | null {
  try { const u = new URL(url); return u.protocol === "https:" ? u.href : null; } catch { return null; }
}

export default function AgentProfileView() {
  const [name, setName] = useState(AGENT_NAME);
  const [query, setQuery] = useState(AGENT_NAME);
  const [profile, setProfile] = useState<AgentProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fee, setFee] = useState<Fee | null>(null);

  const load = useCallback(async (n: string) => {
    if (!n) return;
    setLoading(true);
    setError(null);
    try {
      setProfile(await readAgent(n, n === AGENT_NAME ? AGENT_ID : ""));
    } catch {
      setProfile(null);
      setError(`Couldn't read ${n} from ENS just now.`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { load(name); }, 0);
    return () => clearTimeout(t);
  }, [name, load]);
  useEffect(() => { readFee(PAY).then(setFee).catch(() => {}); }, []);

  if (!NET.ens) {
    return (
      <div className="pay m-wide"><div className="pay-card"><h1 className="m-ask">Settlement agent</h1>
        <p className="m-quiet">ENS identity runs on the Sepolia deployment of Weep.</p></div></div>
    );
  }

  const isOwn = profile?.name === AGENT_NAME;
  const feeProven = Boolean(fee && profile?.accounts.some((a) => a.verified && a.address.toLowerCase() === fee.recipient));

  return (
    <div className="pay m-wide">
      <div className="pay-card ag">
        <header className="pay-to">
          <span className="pay-to-text">
            <span className="pay-to-name">Settlement agent</span>
            <span className="pay-status"><span className="pay-live" aria-hidden />Read live from ENS on {NET.name}</span>
          </span>
        </header>

        <form className="ag-search" onSubmit={(e) => { e.preventDefault(); const q = query.trim().toLowerCase(); if (isEnsName(q)) setName(q); else setError("Enter an ENS name ending in .eth"); }}>
          <label className="sr-only" htmlFor="ag-q">ENS name</label>
          <input id="ag-q" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="name.eth" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          <button type="submit" aria-label="Look it up"><Search size={16} aria-hidden /></button>
        </form>

        {!name && <p className="m-quiet">Look up any ENS name above to see its agent identity.</p>}
        {loading && <p className="m-quiet">Reading {name}…</p>}
        {error && <p className="m-error" role="alert">{error}</p>}

        {profile && !loading && (
          <>
            <h1 className="ag-name">{profile.name}</h1>
            <p className="ag-addr">{profile.address ? <a href={`${NET.explorer}/address/${profile.address}`} target="_blank" rel="noreferrer">{short(profile.address)} <ArrowUpRight size={12} aria-hidden /></a> : "No address set"}</p>

            <section className="ag-block" aria-label="What it does">
              <h2>What it does <small>agent-context · ENSIP-26</small></h2>
              {profile.context ? <pre className="ag-context">{profile.context}</pre> : <p className="m-quiet">No agent-context record.</p>}
              {profile.endpoints.length > 0 && (
                <ul className="ag-list">
                  {profile.endpoints.map((e) => <li key={e.protocol}><span>{e.protocol}</span>{safeLink(e.url) ? <a href={safeLink(e.url)!} target="_blank" rel="noopener noreferrer nofollow">{e.url}</a> : <em title="Only https links open from here">{e.url}</em>}</li>)}
                </ul>
              )}
            </section>

            <section className="ag-block" aria-label="Registry">
              <h2>On-chain identity <small>ERC-8004 · ENSIP-25</small></h2>
              <p className="ag-line"><Mark ok={profile.registry.ok} /> {profile.registry.detail}</p>
              {profile.registry.owner && <p className="ag-sub">Registry entry owned by <a href={`${NET.explorer}/address/${profile.registry.owner}`} target="_blank" rel="noreferrer">{short(profile.registry.owner)}</a> in <a href={`${NET.explorer}/address/${IDENTITY_REGISTRY}`} target="_blank" rel="noreferrer">IdentityRegistry</a></p>}
              {profile.registry.key && <p className="ag-key">{profile.registry.key}</p>}
            </section>

            <section className="ag-block" aria-label="Accounts">
              <h2>Accounts it controls <small>ENSIP-28</small></h2>
              {profile.accounts.length ? (
                <ul className="ag-list">
                  {profile.accounts.map((a) => (
                    <li key={a.address}>
                      <span><Mark ok={a.verified} /></span>
                      <a href={`${NET.explorer}/address/${a.address}`} target="_blank" rel="noreferrer">{short(a.address)}</a>
                      <em>{a.detail}{a.expiresAt && a.verified ? `, until ${when(a.expiresAt)}` : ""}</em>
                    </li>
                  ))}
                </ul>
              ) : <p className="m-quiet">No accounts listed for {NET.name}.</p>}
              {isOwn && fee && <p className="ag-line"><Mark ok={feeProven} /> {feeProven ? "WeepPay's fee recipient is one of these proven accounts" : `WeepPay's fee recipient (${short(fee.recipient)}) isn't a proven account of this name`}</p>}
            </section>

            <section className="ag-block" aria-label="Payment preference">
              <h2>Accepts <small>payment-preference · ENSIP-31</small></h2>
              {profile.preference?.length ? (
                <ol className="ag-pref">{profile.preference.map((p, i) => <li key={i}>{describeAsset(p)}</li>)}</ol>
              ) : <p className="m-quiet">No payment preference set.</p>}
            </section>

            <Link href="/send" className="btn-connect pay-again">Settle a payout</Link>
          </>
        )}
      </div>
    </div>
  );
}
