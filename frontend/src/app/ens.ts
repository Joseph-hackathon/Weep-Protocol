import { createPublicClient, decodeAbiParameters, encodeAbiParameters, encodeFunctionData, getAddress, http, isAddress, parseAbi, toHex, type Hex } from "viem";
import { namehash, normalize, packetToBytes } from "viem/ens";
import { CHAIN, NET } from "./network";
import { parseInteropList, sameAsset, toInterop, type Interop } from "./interop";

export { parseInteropList, sameAsset, toInterop, type Interop };

/**
 * ENS on Weep: who is being paid, and who is settling.
 *
 * Every name is read live from ENSv2 on Sepolia through the Universal Resolver. Nothing here is hard-coded per name:
 *   addr                                     where the payout goes
 *   payment-preference          (ENSIP-31)   which assets, on which chains, the name accepts
 *   agent-context, agent-endpoint[…] (ENSIP-26)   what the settlement agent does and where it runs
 *   agent-registration[…][…]   (ENSIP-25)   the agent's link to its ERC-8004 identity entry
 *   accounts[…], accounts[…][…] (ENSIP-28)   the agent's accounts, each proven by its own EIP-712 signature
 * ENSIP-25, 26, 28 and 31 are Draft proposals; this follows their published text (see docs/ens-integration.md).
 */

export const client = createPublicClient({ chain: CHAIN, transport: http(NET.rpc) });

/** The ERC-8004 IdentityRegistry on Ethereum Sepolia (github.com/erc-8004/erc-8004-contracts). */
export const IDENTITY_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as const;
/** The settlement agent's own name and its ERC-8004 agent id, set per deployment. */
export const AGENT_NAME = (process.env.NEXT_PUBLIC_WEEP_AGENT_ENS || "").trim().toLowerCase();
export const AGENT_ID = (process.env.NEXT_PUBLIC_WEEP_AGENT_ID || "").trim();

export const isEnsName = (s: string) => /^([a-z0-9-_\p{L}\p{N}]+\.)+eth$/iu.test(s.trim());

const UR_ABI = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const DATA_ABI = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);
const ERC721_ABI = parseAbi(["function ownerOf(uint256 tokenId) view returns (address)", "function tokenURI(uint256 tokenId) view returns (string)"]);

const universalResolver = () => {
  const ur = CHAIN.contracts?.ensUniversalResolver?.address;
  if (!ur) throw new Error("ENS isn't available on this network.");
  return ur;
};

/** An ENSIP-24 data record, read through the Universal Resolver (viem has no helper for data records yet). */
export async function dataRecord(name: string, key: string): Promise<Hex | null> {
  const n = normalize(name);
  try {
    const [result] = await client.readContract({
      address: universalResolver(),
      abi: UR_ABI,
      functionName: "resolve",
      args: [toHex(packetToBytes(n)), encodeFunctionData({ abi: DATA_ABI, functionName: "data", args: [namehash(n), key] })],
    });
    const [value] = decodeAbiParameters([{ type: "bytes" }], result);
    return value && value !== "0x" ? value : null;
  } catch {
    return null; // no resolver, or a resolver without data records: treated as "no record"
  }
}

export async function textRecord(name: string, key: string): Promise<string | null> {
  try { return (await client.getEnsText({ name: normalize(name), key })) || null; } catch { return null; }
}

export async function resolveAddress(name: string): Promise<`0x${string}` | null> {
  try { return (await client.getEnsAddress({ name: normalize(name) })) ?? null; } catch { return null; }
}

/* ERC-7930 helpers live in interop.ts so they can be tested on their own. */

/* ── Recipients ── */

/** How a recipient's ENSIP-31 payment preference meets this payout (one token, one chain). */
export type Fit = "accepts" | "prefers-other" | "no-preference";
export type Recipient = {
  name: string;
  address: `0x${string}` | null;
  preference: Interop[] | null;   // null: no record, or a malformed one (ignored, per ENSIP-31)
  fit: Fit;
  rank: number | null;            // 1 = their first choice, when this payout's asset is listed
};

export async function resolveRecipient(name: string): Promise<Recipient> {
  const [address, raw] = await Promise.all([resolveAddress(name), dataRecord(name, "payment-preference")]);
  const preference = raw ? parseInteropList(raw) : null;
  const idx = preference ? preference.findIndex((p) => sameAsset(p, CHAIN.id, NET.token.address)) : -1;
  const fit: Fit = !preference || !preference.length ? "no-preference" : idx >= 0 ? "accepts" : "prefers-other";
  return { name: name.toLowerCase(), address, preference, fit, rank: idx >= 0 ? idx + 1 : null };
}

/** "USDC on Sepolia", "ETH on Base", or the raw token when it isn't one Weep knows. */
export function describeAsset(p: Interop) {
  const chain = p.chainId === BigInt(11155111) ? "Sepolia" : p.chainId === BigInt(1) ? "Ethereum" : p.chainId === BigInt(8453) ? "Base"
    : p.chainId === BigInt(84532) ? "Base Sepolia" : p.chainId === BigInt(10143) ? "Monad testnet" : `chain ${p.chainId}`;
  if (!p.address) return `native asset on ${chain}`;
  if (p.chainId === BigInt(CHAIN.id) && p.address.toLowerCase() === NET.token.address.toLowerCase()) return `${NET.token.symbol} on ${chain}`;
  return `${p.address.slice(0, 6)}…${p.address.slice(-4)} on ${chain}`;
}

/* ── The settlement agent ── */

export type Check = { ok: boolean; detail: string };
export type AgentAccount = { address: `0x${string}`; verified: boolean; expiresAt: number | null; detail: string };
export type AgentProfile = {
  name: string;
  address: `0x${string}` | null;
  context: string | null;
  endpoints: { protocol: string; url: string }[];
  registry: Check & { key: string; owner: `0x${string}` | null; agentURI: string | null };
  accounts: AgentAccount[];
  preference: Interop[] | null;
};

const ENDPOINT_PROTOCOLS = ["web", "mcp", "a2a"] as const;

/** The ENSIP-25 key for this agent's ERC-8004 entry on Sepolia. */
export const registrationKey = (agentId: string) => `agent-registration[${toInterop(CHAIN.id, IDENTITY_REGISTRY)}][${agentId}]`;

const CONSENT_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;
/** ENSIP-28's EIP-712 domain: the chain the name's records live on, no verifying contract. */
export const consentDomain = () => ({ name: "ENS Name Owned Accounts", version: "1", chainId: CHAIN.id }) as const;
export const consentTypes = CONSENT_TYPES;

/** ENSIP-28 list value: abi.encode(address, address, …) as 32-byte words. */
export function parseAccountList(hex: Hex): `0x${string}`[] {
  const b = hex.replace(/^0x/, "");
  if (!b.length || b.length % 64) return [];
  const out: `0x${string}`[] = [];
  for (let i = 0; i < b.length; i += 64) {
    const word = b.slice(i, i + 64);
    if (!/^0{24}/.test(word)) return [];
    out.push(getAddress("0x" + word.slice(24)) as `0x${string}`);
  }
  return out;
}

const TWO_YEARS = 2 * 365 * 24 * 3600;

/** Checks one ENSIP-28 account: its consent record exists, hasn't expired, and was signed by that account. */
export async function verifyAccount(name: string, chainId: number, account: `0x${string}`): Promise<AgentAccount> {
  const proof = await dataRecord(name, `accounts[${chainId}][${account.toLowerCase()}]`);
  if (!proof) return { address: account, verified: false, expiresAt: null, detail: "No consent record" };
  let expiresAt: bigint, signature: Hex;
  try { [expiresAt, signature] = decodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], proof); }
  catch { return { address: account, verified: false, expiresAt: null, detail: "Consent record unreadable" }; }
  const now = BigInt(Math.floor(Date.now() / 1000));
  const exp = Number(expiresAt);
  if (expiresAt === BigInt(0) || signature === "0x") return { address: account, verified: false, expiresAt: exp, detail: "Empty consent" };
  if (now >= expiresAt) return { address: account, verified: false, expiresAt: exp, detail: "Consent expired" };
  if (expiresAt > now + BigInt(TWO_YEARS)) return { address: account, verified: false, expiresAt: exp, detail: "Consent window over two years" };
  const ok = await client.verifyTypedData({
    address: account,
    domain: consentDomain(),
    types: CONSENT_TYPES,
    primaryType: "Consent",
    message: { node: namehash(normalize(name)), accountChainId: BigInt(chainId), account, expiresAt },
    signature,
  }).catch(() => false);
  return { address: account, verified: ok, expiresAt: exp, detail: ok ? "Signed by the account" : "Signature doesn't match" };
}

/** Everything a merchant, a wallet or another agent needs to trust the settlement agent before money moves. */
export async function readAgent(name: string, agentId = AGENT_ID): Promise<AgentProfile> {
  const n = normalize(name);
  const key = agentId ? registrationKey(agentId) : "";
  const [address, context, endpoints, registration, list, pref] = await Promise.all([
    resolveAddress(n),
    textRecord(n, "agent-context"),
    Promise.all(ENDPOINT_PROTOCOLS.map(async (protocol) => ({ protocol, url: await textRecord(n, `agent-endpoint[${protocol}]`) }))),
    key ? textRecord(n, key) : Promise.resolve(null),
    dataRecord(n, `accounts[${CHAIN.id}]`),
    dataRecord(n, "payment-preference"),
  ]);

  let owner: `0x${string}` | null = null, agentURI: string | null = null;
  if (agentId && /^\d+$/.test(agentId)) {
    [owner, agentURI] = await Promise.all([
      client.readContract({ address: IDENTITY_REGISTRY, abi: ERC721_ABI, functionName: "ownerOf", args: [BigInt(agentId)] }).catch(() => null),
      client.readContract({ address: IDENTITY_REGISTRY, abi: ERC721_ABI, functionName: "tokenURI", args: [BigInt(agentId)] }).catch(() => null),
    ]);
  }
  const registry = {
    key,
    owner,
    agentURI,
    ok: Boolean(registration && owner),
    detail: !agentId ? "No agent id set for this deployment"
      : !owner ? `Agent #${agentId} isn't in the ERC-8004 registry`
      : !registration ? "The name doesn't confirm this registry entry"
      : `ERC-8004 agent #${agentId}, confirmed by the name`,
  };

  const accounts = list ? await Promise.all(parseAccountList(list).map((a) => verifyAccount(n, CHAIN.id, a))) : [];
  return {
    name: n,
    address,
    context,
    endpoints: endpoints.filter((e): e is { protocol: (typeof ENDPOINT_PROTOCOLS)[number]; url: string } => Boolean(e.url)),
    registry,
    accounts,
    preference: pref ? parseInteropList(pref) : null,
  };
}

/** Whether an address is one of the agent's proven accounts (used to show who Weep's fee goes to). */
export const provenAccount = (p: AgentProfile | null, address: string | null | undefined) =>
  Boolean(p && address && isAddress(address) && p.accounts.some((a) => a.verified && a.address.toLowerCase() === address.toLowerCase()));

/** For scripts and the agent page: the full ENSIP-28 consent message for one account. */
export const consentMessage = (name: string, chainId: number, account: `0x${string}`, expiresAt: bigint) =>
  ({ node: namehash(normalize(name)), accountChainId: BigInt(chainId), account, expiresAt });

/** abi.encode(uint256 expiresAt, bytes signature): the ENSIP-28 proof value. */
export const encodeProof = (expiresAt: bigint, signature: Hex) => encodeAbiParameters([{ type: "uint256" }, { type: "bytes" }], [expiresAt, signature]);
