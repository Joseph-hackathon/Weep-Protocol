# Uniswap Trading API: developer feedback

From integrating the Trading API into Weep's payout flow on Ethereum Sepolia: an `EXACT_OUTPUT` swap that funds a group payout for exactly the shortfall, then a separate WeepPay transaction. Integration: [`frontend/src/app/api/fund/route.ts`](frontend/src/app/api/fund/route.ts), [`frontend/src/app/uniswap.ts`](frontend/src/app/uniswap.ts), [`docs/uniswap-integration.md`](docs/uniswap-integration.md).

## What worked

- **The OpenAPI spec** (`https://trade-api.gateway.uniswap.org/v1/api.json`) is complete and precise. Every request and response field we used (`QuoteRequest`, `ApprovalRequest`, `CreateSwapRequest`, `ClassicQuote`, `TransactionRequest`) is there, with enums and descriptions. It was the source we built from.
- **`EXACT_OUTPUT`** fits payouts exactly: we ask for the precise USDC shortfall, and `input.maximumAmount` gives the payer an honest "at most" figure before they sign.
- **`swapTransaction` on permit-free classic quotes** saves a round trip for native-ETH funding.
- **Testnet support through the API**, including Sepolia, lets the whole fund-then-settle flow run without mainnet funds.

## Friction

- **Docs URLs redirect.** Canonical pages such as `/docs/trading/swapping-api/getting-started` return a 303 to `/llms.mdx/...`. The API reference pages for `check_approval`, `quote` and `swap` under `/llms.mdx/docs/api-reference/` returned 404, so the field-level reference was only reachable through the OpenAPI file.
- **The guides show `EXACT_INPUT` only.** `EXACT_OUTPUT` (the natural fit for "I need exactly X to pay someone") is documented only in the spec's `TradeType` description.
- **Signing `permitData` is shown in ethers v5 style** (`_signTypedData(domain, types, values)`). With viem or a raw `eth_signTypedData_v4` call, the integrator has to infer the `primaryType`, add `EIP712Domain` and map `values` → `message`. A short viem example would remove the guesswork.
- **Routing per testnet isn't stated.** The supported-chains table leaves UniswapX blank for Sepolia, which implies classic-only, but nothing says so. We pin `protocols: ["V2", "V3", "V4"]` to be safe.
- **Common testnet token addresses** (WETH, USDC on Sepolia) aren't listed next to the supported chains, so we verified them on-chain ourselves.

## Requests

1. A viem (`signTypedData`) example for `permitData`, including `primaryType`.
2. An `EXACT_OUTPUT` example in the getting-started guide.
3. A per-chain list of routing types (CLASSIC / UniswapX) that actually work, especially on testnets.
4. Reference token addresses per testnet on the supported-chains page.
5. Working, non-redirecting URLs for the API reference pages.
