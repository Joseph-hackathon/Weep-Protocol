# Funding a payout through Uniswap (Sepolia build)

WeepPay pays a group in one token. When the payer doesn't hold enough of it, the **Fund** step closes the gap with the Uniswap Trading API, inside the same Send flow. Code: [`frontend/src/app/uniswap.ts`](../frontend/src/app/uniswap.ts), [`frontend/src/app/api/fund/route.ts`](../frontend/src/app/api/fund/route.ts), [`frontend/src/app/send/SendFlow.tsx`](../frontend/src/app/send/SendFlow.tsx).

## Flow

1. **Need.** Every share plus Weep's fee (paid on top), in USDC base units.
2. **Shortfall.** Need minus the payer's USDC balance. Zero means no swap at all.
3. **Quote.** `POST /quote` with `type: EXACT_OUTPUT`, `amount` = the shortfall, `tokenOut` = this deployment's payout token, `tokenIn` = the asset the payer chose, `protocols: [V2, V3, V4]`, `autoSlippage: DEFAULT`. The payer sees what they pay, the most they could pay, the output, price impact, slippage, route and network fee.
4. **Approve (ERC-20 inputs).** `POST /check_approval`; if it returns a transaction, the payer signs it.
5. **Permit.** If the quote carries `permitData`, the payer signs it (EIP-712, `eth_signTypedData_v4`).
6. **Swap.** `POST /swap` with the quote (and signature + `permitData` together, or neither), `refreshGasPrice` and `simulateTransaction`. A permit-free classic quote's own `swapTransaction` is used directly. The calldata is checked: non-empty, and for this chain.
7. **Verify.** After the swap confirms, Weep reads the payer's USDC balance. Only when it covers the need does the payout continue.
8. **Settle.** The usual WeepPay approval and payment, as its own transaction.

Quotes older than 30 seconds are refreshed before signing. A quote applies only to the exact payment it was made for: change a name, an amount or the total, and it's dropped.

## Guarantees

- **Two transactions.** Swap, then payout. If the swap lands and the payout doesn't, the USDC stays in the payer's wallet and the payout can be retried.
- **The key stays on the server.** `UNISWAP_API_KEY` is read only by `/api/fund`.
- **Fixed output.** The route rejects any quote whose chain or output token isn't this deployment's payout token.
- **Allowlisted input.** The payer funds from native ETH or an ERC-20 in `NEXT_PUBLIC_FUND_TOKENS`, nothing else.
- **People sign.** The approval, the permit, the swap and the payout are each confirmed in the payer's wallet.
- **Matches the contract.** Before any money moves, Weep reads WeepPay's `token()` and stops if it isn't this deployment's payout token.
- **Enough to finish.** Before the swap, the payer's balance must cover the quote's maximum input; for ETH, plus a reserve for the swap and payout gas. Otherwise Swap stays off and the screen shows what's missing.
- **Fresh quotes.** The panel counts down each quote's 30 seconds; an expired quote is fetched again before anything is signed.
- **No silent failure.** A confirmed swap stays on screen, linked to Etherscan, until the payout lands. Retrying the payout doesn't swap again.

The full path, with every check and what happens when something stops: [payment-flow.md](payment-flow.md).

## Configuration

| Variable | |
|---|---|
| `UNISWAP_API_KEY` | Trading API key (server only) |
| `NEXT_PUBLIC_FUND_TOKENS` | Optional ERC-20 funding assets: `0xaddress:SYMBOL:decimals,…` |
| `NEXT_PUBLIC_PAYOUT_TOKEN` / `_DECIMALS` / `_SYMBOL` | The payout token WeepPay was deployed with (USDC on Sepolia by default) |

Requests pin `x-universal-router-version: 2.1.2` (Sepolia: `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3`).
