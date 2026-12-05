import { test } from "node:test";
import assert from "node:assert/strict";
import { friendly } from "./errors.ts";

const FALLBACK = "Something went wrong. Nothing was sent.";

test("Weep's own sentences pass through", () => {
  assert.equal(friendly(new Error("sam.eth now points to a different wallet. Check it, then send again. Nothing was sent."), FALLBACK),
    "sam.eth now points to a different wallet. Check it, then send again. Nothing was sent.");
});

test("raw library errors never reach the screen", () => {
  const raw = 'The contract function "pay" reverted.\n\nContract Call:\n  address: 0xFf1AeA63B6d86F123814CBA016b232d8C4439879\nDocs: https://viem.sh/docs\nVersion: viem@2.56.0';
  assert.equal(friendly(new Error(raw), FALLBACK), "The network turned it down. Nothing was sent.");
  assert.equal(friendly(new Error("Cannot read properties of undefined (reading 'x')"), FALLBACK), FALLBACK);
  assert.equal(friendly(new Error("x".repeat(400)), FALLBACK), FALLBACK);
});

test("common wallet errors become plain sentences", () => {
  assert.match(friendly(new Error("insufficient funds for gas * price + value"), FALLBACK), /enough/);
  assert.match(friendly(new Error("nonce too low"), FALLBACK), /another transaction/);
  assert.match(friendly(new Error("TypeError: Failed to fetch"), FALLBACK), /connection/);
});

test("a viem shortMessage is preferred over the long message", () => {
  const e = Object.assign(new Error("long\nlong\nVersion: viem@2"), { shortMessage: "User rejected the request." });
  assert.equal(friendly(e, FALLBACK), "User rejected the request.");
});

test("nothing to show gives the fallback", () => {
  assert.equal(friendly(null, FALLBACK), FALLBACK);
  assert.equal(friendly(new Error(""), FALLBACK), FALLBACK);
});
