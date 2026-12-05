# ENS in Weep (Sepolia build)

ENS is how Weep knows **who is being paid, and how**, and how anyone can check **who is settling**. Everything is read live from ENSv2 on Ethereum Sepolia through the Universal Resolver (`0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`); nothing is hard-coded per name. Code: [`frontend/src/app/ens.ts`](../frontend/src/app/ens.ts), [`interop.ts`](../frontend/src/app/interop.ts).

ENSIP-25, 26, 28 and 31 are **Draft** proposals. Weep follows their published text as of December 2026.

## Recipients

A recipient's contact can be an email, a wallet or an ENS name. For a name, Weep reads:

| Record | Kind | Used for |
|---|---|---|
| `addr` | address | The wallet the share is paid to |
| `payment-preference` | data (ENSIP-24), ENSIP-31 | Whether the name accepts this payout's asset on this chain |

`payment-preference` is a run of ERC-7930 interoperable addresses, most preferred first. Weep builds the payout's own entry (USDC on chain 11155111) and looks for it:

- **listed** → "takes USDC", with its rank;
- **no record** → paid as usual (ENSIP-31: absence doesn't mean the asset isn't accepted);
- **record lists other assets only** → the payment is blocked until the sender confirms, next to that name, that they still want to pay in USDC;
- **malformed record** → ignored entirely, as ENSIP-31 requires.

Names resolve as they're typed, and **again right before paying**. If a name now points to a different wallet than the one shown, nothing is sent.

## The settlement agent

The deployment's agent name (`NEXT_PUBLIC_WEEP_AGENT_ENS`) is shown on Send ("Settled by …") and in full at `/agent`:

| Record | Proposal | Check |
|---|---|---|
| `agent-context` | ENSIP-26 | What the agent settles, on which network, in which asset, and that the payer signs everything |
| `agent-endpoint[web]` (`[mcp]`, `[a2a]` if published) | ENSIP-26 | Where it runs; only live endpoints are published |
| `agent-registration[<ERC-7930 registry>][<agentId>]` | ENSIP-25 | Non-empty, **and** the agent id exists in the ERC-8004 IdentityRegistry (`0x8004A818BFB912233c491871b3d84c89A494BD9e`) |
| `accounts[11155111]` | ENSIP-28 | The agent's accounts, as `abi.encode(address, …)` |
| `accounts[11155111][<account>]` | ENSIP-28 | `abi.encode(uint256 expiresAt, bytes signature)`; the EIP-712 `Consent` must be signed by that account (EOA or ERC-1271), unexpired, and expire within two years |
| `payment-preference` | ENSIP-31 | What the agent accepts |

WeepPay's fee recipient is compared with the proven accounts, so the payer can see the fee goes to the agent's own, signature-proven account.

## Publishing the agent's records

[`contracts/scripts/ens-agent.js`](../contracts/scripts/ens-agent.js) does it in one run from the agent's account: it registers in ERC-8004 (unless `AGENT_ID` is given), signs the ENSIP-28 consent, writes all six records in one `multicall` to the name's resolver, then reads each back through the Universal Resolver and checks the signature.

```bash
AGENT_ENS=<name>.eth WEB_URL=https://<sepolia deployment> WEEP_PAY=0x<WeepPay> \
  npx hardhat run scripts/ens-agent.js --network sepolia
```

Register the name first at https://sepolia.app.ens.domains, with this account as its manager.

## Tests

`npm test` in `frontend/` checks the ERC-7930 encoder and parser against the examples published in ENSIP-25 and ENSIP-31 ([`interop.test.mts`](../frontend/src/app/interop.test.mts)).
