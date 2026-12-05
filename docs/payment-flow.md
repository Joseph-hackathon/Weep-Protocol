# One payout, end to end (Ethereum Sepolia)

How a group payout moves on the Sepolia build: who is paid, who settles it, where the money comes from, and what the payer approves at each step. Code paths are relative to `frontend/src/app/`.

```mermaid
sequenceDiagram
  participant P as Payer
  participant W as Weep
  participant E as ENS (Sepolia)
  participant U as Uniswap Trading API
  participant C as WeepPay

  P->>W: "Pay the team $500: alice.eth 40%, rest equal"
  W->>W: Rows, exact cents, checked against the total
  W->>E: Each name: addr + payment-preference (ENSIP-31)
  W->>E: Settlement agent: context, ERC-8004 link, proven accounts
  W-->>P: Review: who, how much, which asset, fee on top
  alt Payer is short of USDC
    W->>U: check_approval, quote (EXACT_OUTPUT of the shortfall)
    W-->>P: Pay at most, get exactly, impact, slippage, fees, expiry
    P->>U: Permit2 approval / signature, then the swap (tx 1)
    W->>W: Swap confirmed, USDC balance covers shares + fee
  end
  W->>E: Re-resolve every name (stop if one moved)
  P->>C: pay(): everyone at once (tx 2)
  W-->>P: One receipt: names, shares, fee, swap + payout on Etherscan
```

## Steps and checks

| # | Step | Check before going on | Where |
|---|---|---|---|
| 1 | Describe the payout in plain words, or add people by hand | Every row has a name and an email, wallet or ENS name | `send/SendFlow.tsx`, `api/send/parse/route.ts` |
| 2 | Shares worked out to the cent | They add up to the approved total exactly | `allocate.ts` |
| 3 | ENS names resolved live | The name has a wallet on Sepolia. If its `payment-preference` lists other assets, the payer must confirm paying in USDC anyway | `ens.ts` → `resolveRecipient` |
| 4 | Settlement agent read from its ENS name | The ERC-8004 entry exists and the name confirms it (ENSIP-25). Each listed account has an unexpired EIP-712 consent signed by that account (ENSIP-28) | `ens.ts` → `readAgent`, `/agent` |
| 5 | Payout token checked | WeepPay's `token()` is the payout token this deployment uses | `chain.ts` → `settlementToken` |
| 6 | Shortfall quoted (only if needed) | The asset is on the funding allowlist, the output is the payout token on Sepolia, and the payer holds enough input plus gas | `uniswap.ts`, `api/fund/route.ts` |
| 7 | Swap, signed by the payer | Classic route only. A quote older than 30 s is fetched again. The swap confirms on-chain | `send/SendFlow.tsx` → `runFund` |
| 8 | Balance verified | The USDC balance now covers every share plus Weep's fee | `send/SendFlow.tsx` → `runFund` |
| 9 | Names re-resolved | Every name still points to the wallet the payer reviewed | `send/SendFlow.tsx` → `send` |
| 10 | Payout, signed by the payer | WeepPay pays up to 100 people in one transaction, with the fee on top | `pay.ts`, `contracts/WeepPay.sol` |
| 11 | Receipt | Shows names, shares, fee, the swap and the payout, each linked to Etherscan | `send/SendFlow.tsx` |

## When something stops

| What happens | What the payer sees | Where the money is |
|---|---|---|
| A name has no wallet | The payment can't be sent until the name is fixed | Not moved |
| A name's preference doesn't list USDC on Sepolia | A clear note, plus a choice to pay in USDC anyway | Not moved |
| No Uniswap route, or the quote fails | The API's reason, in plain words | Not moved |
| Not enough of the input asset, or not enough gas | How much is needed against how much the wallet has; Swap stays off | Not moved |
| Payer rejects a signature | "Cancelled. Nothing was paid." | Not moved |
| Swap confirms, payout fails or is rejected | "Swap confirmed", with a link to it. The USDC stays in the payer's wallet, and Send retries the payout without swapping again | In the payer's wallet, as USDC |
| A name changed wallets between review and payout | The payout stops and shows the new address | In the payer's wallet |

The swap and the payout are two separate transactions. Weep never presents them as one.
