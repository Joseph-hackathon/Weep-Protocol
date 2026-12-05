import type { Chain } from "viem";
import { monadTestnet, sepolia } from "viem/chains";

/**
 * The network one Weep deployment settles on, chosen with NEXT_PUBLIC_NETWORK:
 *   monad-testnet (default) — the live preview: AUSD test dollars, mintable for demos
 *   sepolia                 — Ethereum Sepolia: USDC payouts, recipients and the settlement agent resolved through
 *                             ENSv2, and payouts funded through the Uniswap Trading API
 * Everything chain-specific (RPC, explorer, payout token and its decimals, contract addresses) comes from here.
 */
export type NetworkId = "monad-testnet" | "sepolia";
export type PayoutToken = { address: `0x${string}`; decimals: number; symbol: string; mintable: boolean };
export type Network = {
  id: NetworkId;
  chain: Chain;
  name: string;
  /** How the network is named in full: "Monad testnet", "Ethereum Sepolia". */
  label: string;
  rpc: string;
  explorer: string;
  faucet: string;
  token: PayoutToken;
  /** ENS names resolve for recipients and the settlement agent (ENSv2 lives on Sepolia). */
  ens: boolean;
  /** A payer short of the payout token can fund the payout through Uniswap. */
  uniswap: boolean;
};

const env = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
const addr = (v: string | undefined, fallback: string) => (env(v) ?? fallback) as `0x${string}`;

const ID: NetworkId = env(process.env.NEXT_PUBLIC_NETWORK) === "sepolia" ? "sepolia" : "monad-testnet";

const MONAD_RPC = env(process.env.NEXT_PUBLIC_MONAD_RPC) ?? "https://testnet-rpc.monad.xyz";
const SEPOLIA_RPC = env(process.env.NEXT_PUBLIC_SEPOLIA_RPC) ?? "https://ethereum-sepolia-rpc.publicnode.com";

const withRpc = (chain: Chain, rpc: string): Chain => ({ ...chain, rpcUrls: { ...chain.rpcUrls, default: { http: [rpc] } } });

const NETWORKS: Record<NetworkId, Network> = {
  "monad-testnet": {
    id: "monad-testnet",
    chain: withRpc(monadTestnet, MONAD_RPC),
    name: "Monad",
    label: "Monad testnet",
    rpc: MONAD_RPC,
    explorer: "https://testnet.monadexplorer.com",
    faucet: "https://faucet.monad.xyz",
    // Agora USD (test), 18 decimals
    token: { address: addr(process.env.NEXT_PUBLIC_AUSD, "0xcEF38D455529Dbc2e37654452C288C25e18ADea4"), decimals: 18, symbol: "AUSD", mintable: true },
    ens: false,
    uniswap: false,
  },
  sepolia: {
    id: "sepolia",
    chain: withRpc(sepolia, SEPOLIA_RPC),
    name: "Ethereum Sepolia",
    label: "Ethereum Sepolia",
    rpc: SEPOLIA_RPC,
    explorer: "https://sepolia.etherscan.io",
    faucet: "https://cloud.google.com/application/web3/faucet/ethereum/sepolia",
    // Circle's USDC on Sepolia, 6 decimals. NEXT_PUBLIC_PAYOUT_TOKEN must match the token WeepPay was deployed with.
    token: {
      address: addr(process.env.NEXT_PUBLIC_PAYOUT_TOKEN, "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"),
      decimals: Number(env(process.env.NEXT_PUBLIC_PAYOUT_DECIMALS) ?? 6),
      symbol: env(process.env.NEXT_PUBLIC_PAYOUT_SYMBOL) ?? "USDC",
      mintable: false,
    },
    ens: true,
    uniswap: true,
  },
};

export const NET = NETWORKS[ID];
export const CHAIN = NET.chain;
/** The asset that pays network fees: MON or ETH. */
export const NATIVE_SYMBOL = NET.chain.nativeCurrency.symbol;
