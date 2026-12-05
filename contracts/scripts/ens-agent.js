import hre from "hardhat";
import { existsSync, readFileSync } from "node:fs";

/**
 * Publishes the Weep settlement agent's identity on ENSv2 (Sepolia), so any merchant, wallet or agent can find it,
 * verify it and see how it settles before money moves. One run does it all, from the agent's own account:
 *
 *   1 ERC-8004   registers the agent in the IdentityRegistry (skipped when AGENT_ID is already set)
 *   2 ENSIP-28   signs the account-ownership consent (EIP-712) with this account
 *   3 ENS        writes every record in one multicall to the name's resolver:
 *                  agent-context, agent-endpoint[web]                         (ENSIP-26, text)
 *                  agent-registration[<registry>][<agentId>] = "1"          (ENSIP-25, text)
 *                  accounts[11155111], accounts[11155111][<account>]        (ENSIP-28, data)
 *                  payment-preference = USDC on Sepolia                      (ENSIP-31, data)
 *   4 Reads every record back through the Universal Resolver and checks the consent signature.
 *
 *   AGENT_ENS=weep.eth WEB_URL=https://… WEEP_PAY=0x… npx hardhat run scripts/ens-agent.js --network sepolia
 *
 * Register the name first at https://sepolia.app.ens.domains. Classic names: make this account the manager. ENSv2
 * names: the owner grants this account text and data roles on the resolver (the script prints the call). PRIVATE_KEY in
 * contracts/.env must be that account; it is also listed as the agent's account (set it as FEE_RECIPIENT when
 * deploying so the name proves where Weep's fee goes). ENSIP-25/26/28/31 are Draft: this follows their text.
 */
const CHAIN_ID = 11155111;
const IDENTITY_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const PAYOUT_TOKEN = process.env.PAYOUT_TOKEN || "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const CONSENT_DAYS = Number(process.env.CONSENT_DAYS || 180);

const { ethers } = hre;
const coder = ethers.AbiCoder.defaultAbiCoder();

/** ERC-7930 v1, EVM chain; no address = the chain's native asset. */
function interop(chainId, address) {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = "0" + ref;
  const addr = address ? address.toLowerCase().replace(/^0x/, "") : "";
  return "0x0001" + "0000" + (ref.length / 2).toString(16).padStart(2, "0") + ref + (addr.length / 2).toString(16).padStart(2, "0") + addr;
}

/** DNS wire format, as the Universal Resolver takes names. */
function dnsEncode(name) {
  const bytes = [];
  for (const label of name.split(".")) {
    const b = ethers.toUtf8Bytes(label);
    bytes.push(b.length, ...b);
  }
  bytes.push(0);
  return ethers.hexlify(new Uint8Array(bytes));
}

const RESOLVER_ABI = [
  "function setText(bytes32 node, string key, string value)",
  "function setData(bytes32 node, string key, bytes value)",
  "function multicall(bytes[] data) returns (bytes[])",
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
];
/** ENSv2 PermissionedResolver: setters take the DNS-encoded name, and writers hold roles on the resolver. */
const V2_RESOLVER_ABI = [
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)",
  "function multicall(bytes[] data) returns (bytes[])",
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
];
const UR_ABI = [
  "function findResolver(bytes name) view returns (address, bytes32, uint256)",
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
];
const REGISTRY_ABI = [
  "function register(string agentURI) returns (uint256 agentId)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
];

async function main() {
  if (hre.network.config.chainId !== CHAIN_ID) throw new Error("Run with --network sepolia");
  const name = (process.env.AGENT_ENS || "").trim().toLowerCase();
  const web = (process.env.WEB_URL || "").trim().replace(/\/$/, "");
  // WEEP_PAY, or the address deploy-sepolia.js saved
  const saved = existsSync("deployments/sepolia.json") ? JSON.parse(readFileSync("deployments/sepolia.json", "utf8")) : null;
  const weepPay = (process.env.WEEP_PAY || saved?.WeepPay?.address || "").trim();
  if (!name.endsWith(".eth")) throw new Error("Set AGENT_ENS to the agent's ENS name, e.g. weep.eth");
  if (!/^https:\/\//.test(web)) throw new Error("Set WEB_URL to the live Sepolia deployment, e.g. https://weep-sepolia.vercel.app");
  if (!ethers.isAddress(weepPay)) throw new Error("Set WEEP_PAY to the WeepPay address from deploy-sepolia.js");

  const [signer] = await ethers.getSigners();
  const account = signer.address;
  const node = ethers.namehash(name);
  console.log("Agent name:   ", name);
  console.log("Agent account:", account);

  // The name's resolver, found the way every client finds it
  const ur = new ethers.Contract(UNIVERSAL_RESOLVER, UR_ABI, signer);
  const [resolverAt] = await ur.findResolver(dnsEncode(name));
  if (resolverAt === ethers.ZeroAddress) throw new Error(`${name} has no resolver yet. Register it at https://sepolia.app.ens.domains first.`);
  console.log("Resolver:     ", resolverAt);
  // ENSv2 names use a PermissionedResolver; it answers hasRootRoles, a classic resolver doesn't
  const v2 = new ethers.Contract(resolverAt, V2_RESOLVER_ABI, signer);
  const ROLES = (1n << 4n) | (1n << 24n); // ROLE_SET_TEXT | ROLE_SET_DATA
  const isV2 = await v2.hasRootRoles(ROLES, account).then(() => true, () => false);
  const resolver = isV2 ? v2 : new ethers.Contract(resolverAt, RESOLVER_ABI, signer);
  const target = isV2 ? dnsEncode(name) : node;
  if (isV2 && !(await v2.hasRootRoles(ROLES, account))) {
    const grant = new ethers.Interface(["function grantRootRoles(uint256 roleBitmap, address account)"]).encodeFunctionData("grantRootRoles", [ROLES, account]);
    throw new Error(`${account} can't write records on ${name}'s resolver yet. From the name's owner, call grantRootRoles(${ROLES}, ${account}) on ${resolverAt} (calldata ${grant}), then run this again.`);
  }
  console.log("Resolver type:", isV2 ? "ENSv2 PermissionedResolver" : "classic");

  // 1 · ERC-8004 identity
  let agentId = (process.env.AGENT_ID || "").trim();
  const registry = new ethers.Contract(IDENTITY_REGISTRY, REGISTRY_ABI, signer);
  if (!agentId) {
    console.log("\nRegistering in the ERC-8004 IdentityRegistry…");
    const receipt = await (await registry.register(`${web}/agent`)).wait();
    const log = receipt.logs.map((l) => { try { return registry.interface.parseLog(l); } catch { return null; } }).find((l) => l?.name === "Registered");
    if (!log) throw new Error("Registered event not found");
    agentId = log.args.agentId.toString();
    console.log("Agent id:     ", agentId, "· tx", receipt.hash);
  } else {
    const owner = await registry.ownerOf(agentId);
    console.log("Agent id:     ", agentId, "(already registered, owner", owner + ")");
  }

  // 2 · ENSIP-28 consent, signed by the listed account
  const expiresAt = BigInt(Math.floor(Date.now() / 1000) + CONSENT_DAYS * 86400);
  const signature = await signer.signTypedData(
    { name: "ENS Name Owned Accounts", version: "1", chainId: CHAIN_ID },
    { Consent: [{ name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" }, { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" }] },
    { node, accountChainId: CHAIN_ID, account, expiresAt },
  );

  // 3 · Every record, in one transaction
  const registrationKey = `agent-registration[${interop(CHAIN_ID, IDENTITY_REGISTRY)}][${agentId}]`;
  const context = [
    `# Weep settlement agent`,
    ``,
    `Settles group payouts: one approved total, exact shares, one WeepPay transaction to up to 100 people.`,
    ``,
    `- Network: Ethereum Sepolia (${CHAIN_ID})`,
    `- Payout asset: USDC ${PAYOUT_TOKEN}`,
    `- Settlement contract: WeepPay ${weepPay}`,
    `- Recipients: wallet, email, or ENS name; each name's payment-preference (ENSIP-31) is checked before allocation`,
    `- Funding: a payer short of USDC swaps for the exact shortfall through the Uniswap Trading API`,
    `- Approval: the payer signs every swap and every payout; nothing moves without it`,
    `- Fee: 0.3% on top, paid to this agent's account; recipients receive 100%`,
    `- Identity: ERC-8004 agent #${agentId}, IdentityRegistry ${IDENTITY_REGISTRY}`,
  ].join("\n");
  const records = [
    ["setText", [target, "agent-context", context]],
    ["setText", [target, "agent-endpoint[web]", web]],
    ["setText", [target, registrationKey, "1"]],
    ["setData", [target, `accounts[${CHAIN_ID}]`, coder.encode(["address"], [account])]],
    ["setData", [target, `accounts[${CHAIN_ID}][${account.toLowerCase()}]`, coder.encode(["uint256", "bytes"], [expiresAt, signature])]],
    ["setData", [target, "payment-preference", interop(CHAIN_ID, PAYOUT_TOKEN)]],
  ];
  console.log("\nWriting", records.length, "records…");
  const tx = await resolver.multicall(records.map(([fn, args]) => resolver.interface.encodeFunctionData(fn, args)));
  const written = await tx.wait();
  console.log("Records tx:   ", written.hash);

  // 4 · Read it all back the way the app does: through the Universal Resolver
  const iface = new ethers.Interface(RESOLVER_ABI);
  const read = async (fn, key) => {
    const [out] = await ur.resolve(dnsEncode(name), iface.encodeFunctionData(fn, [node, key]));
    return iface.decodeFunctionResult(fn, out)[0];
  };
  const back = {
    context: await read("text", "agent-context"),
    web: await read("text", "agent-endpoint[web]"),
    registration: await read("text", registrationKey),
    accounts: await read("data", `accounts[${CHAIN_ID}]`),
    proof: await read("data", `accounts[${CHAIN_ID}][${account.toLowerCase()}]`),
    preference: await read("data", "payment-preference"),
  };
  const [exp, sig] = coder.decode(["uint256", "bytes"], back.proof);
  const recovered = ethers.verifyTypedData(
    { name: "ENS Name Owned Accounts", version: "1", chainId: CHAIN_ID },
    { Consent: [{ name: "node", type: "bytes32" }, { name: "accountChainId", type: "uint256" }, { name: "account", type: "address" }, { name: "expiresAt", type: "uint256" }] },
    { node, accountChainId: CHAIN_ID, account, expiresAt: exp },
    sig,
  );
  const checks = [
    ["agent-context", back.context === context],
    ["agent-endpoint[web]", back.web === web],
    ["agent-registration (ENSIP-25)", back.registration === "1"],
    ["accounts list (ENSIP-28)", back.accounts.toLowerCase() === coder.encode(["address"], [account]).toLowerCase()],
    ["account consent signature (ENSIP-28)", recovered === account],
    ["payment-preference (ENSIP-31)", back.preference.toLowerCase() === interop(CHAIN_ID, PAYOUT_TOKEN)],
  ];
  console.log("");
  for (const [label, ok] of checks) console.log(ok ? "  ✓" : "  ✗", label);
  if (checks.some(([, ok]) => !ok)) throw new Error("Some records didn't read back as written.");

  console.log("\nSet these on the Sepolia deployment, then redeploy:\n");
  console.log(`NEXT_PUBLIC_WEEP_AGENT_ENS=${name}`);
  console.log(`NEXT_PUBLIC_WEEP_AGENT_ID=${agentId}`);
  console.log(`\nConsent valid until ${new Date(Number(expiresAt) * 1000).toISOString().slice(0, 10)}. Run again before then to renew.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
