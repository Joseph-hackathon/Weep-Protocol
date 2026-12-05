// The ERC-7930 encodings Weep reads from and writes to ENS, checked against the examples in ENSIP-25 and ENSIP-31.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInteropList, sameAsset, toInterop } from "./interop.ts";

const USDC_ETH = "0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDC_BASE = "0x0001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ETH_NATIVE = "0x00010000010100";

test("encodes the ENSIP-31 example entries", () => {
  assert.equal(toInterop(1, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"), USDC_ETH);
  assert.equal(toInterop(8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"), USDC_BASE);
  assert.equal(toInterop(1), ETH_NATIVE);
});

test("encodes the ENSIP-25 ERC-8004 registry example", () => {
  assert.equal(toInterop(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"), "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432");
});

test("parses a concatenated payment preference in order", () => {
  const list = parseInteropList(`${USDC_ETH}${USDC_BASE.slice(2)}${ETH_NATIVE.slice(2)}`);
  assert.ok(list);
  assert.equal(list.length, 3);
  assert.equal(list[0].chainId, BigInt(1));
  assert.equal(list[1].chainId, BigInt(8453));
  assert.equal(list[2].address, null);
  assert.ok(sameAsset(list[0], 1, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"));
  assert.ok(sameAsset(list[2], 1, null));
  assert.ok(!sameAsset(list[1], 1, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"));
});

test("a malformed entry voids the whole record", () => {
  assert.equal(parseInteropList(`${USDC_ETH}0002`), null);
  assert.equal(parseInteropList("0x0001000001"), null);
});

test("round-trips Sepolia USDC", () => {
  const usdc = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
  const [e] = parseInteropList(toInterop(11155111, usdc))!;
  assert.ok(sameAsset(e, 11155111, usdc));
});
