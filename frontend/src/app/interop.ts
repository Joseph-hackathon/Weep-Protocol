import { getAddress, type Hex } from "viem";

/**
 * ERC-7930 interoperable addresses, as ENS uses them: ENSIP-25 names a registry with one, and an ENSIP-31
 * payment preference is a run of them, one per accepted asset.
 */
export type Interop = { chainType: number; chainId: bigint | null; address: `0x${string}` | null };

/** ERC-7930 v1 for an EVM chain (chain type 0x0000); `address` omitted for the chain's native asset. */
export function toInterop(chainId: number | bigint, address?: string): Hex {
  let ref = BigInt(chainId).toString(16);
  if (ref.length % 2) ref = "0" + ref;
  const refLen = ref.length / 2;
  const addr = address ? address.toLowerCase().replace(/^0x/, "") : "";
  return `0x0001${"0000"}${refLen.toString(16).padStart(2, "0")}${ref}${(addr.length / 2).toString(16).padStart(2, "0")}${addr}`;
}

/** Splits an ENSIP-31 record into its ERC-7930 entries. Any malformed entry voids the whole record (ENSIP-31). */
export function parseInteropList(hex: Hex): Interop[] | null {
  const b = hex.replace(/^0x/, "");
  const out: Interop[] = [];
  let i = 0;
  const take = (bytes: number) => { const s = b.slice(i, i + bytes * 2); if (s.length !== bytes * 2) throw new Error("short"); i += bytes * 2; return s; };
  try {
    while (i < b.length) {
      if (take(2) !== "0001") return null;           // version 1
      const chainType = parseInt(take(2), 16);
      const refLen = parseInt(take(1), 16);
      const ref = refLen ? take(refLen) : "";
      const addrLen = parseInt(take(1), 16);
      const addr = addrLen ? take(addrLen) : "";
      if (chainType === 0 && addrLen !== 0 && addrLen !== 20) return null;
      out.push({ chainType, chainId: ref ? BigInt("0x" + ref) : null, address: addr ? (getAddress("0x" + addr) as `0x${string}`) : null });
    }
  } catch { return null; }
  return out;
}

export const sameAsset = (a: Interop, chainId: number, token: string | null) =>
  a.chainType === 0 && a.chainId === BigInt(chainId) && (token ? a.address?.toLowerCase() === token.toLowerCase() : a.address === null);

