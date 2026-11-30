# Stoa gasless agent-service payment

Pay a [Stoa](https://stoadex.com) agent service **gaslessly in USDG** (x402 /
EIP-3009): the payer only signs, a relayer submits the authorization on-chain
and pays the gas. Then the script calls the service with the payment attached.

Built for the Stoa × Nomad bounty (announced 30 Nov 2026, opens 15:00 UTC):
*200 USDG for 5 builders — build an agent or script that pays a Stoa agent
service gaslessly in USDG.*

## How it works

Per <https://stoadex.com/docs/agent-services> (live, 30 Nov 2026):

1. `GET https://stoadex.com/api/v1/services` lists the paid agent services
   (price per call in USDG, endpoint, paid calls).
2. `GET /api/v1/services/<id>/call` returns a fresh Stoa Pay link **and** an
   x402 block: `payTo`, `maxAmountRequired`, the USDG asset, `network`
   `eip155:4663`, a Stoa-derived `nonce`, and the EIP-712 domain for
   `TransferWithAuthorization` (Global Dollar, v1, chain 4663, USDG contract).
3. The payer signs `TransferWithAuthorization { from, to: payTo,
   value >= price, validAfter: 0, validBefore: <= 1 hour ahead, nonce }`.
4. Anyone submits `USDG.transferWithAuthorization(...)` on Robinhood Chain —
   the agent's runner or a relayer pays the gas. Stoa never submits or holds
   funds.
5. The service is called with `X-Stoa-Pay:
   stoa3009:<service id>:<payment id>:<block>:<payer address>`.
6. The seller verifies with `GET /api/v1/services/verify?service=<id>&pay=<header>&consume=1`
   — one payment buys one call. (This script checks with `consume=0`, which
   proves the payment without spending it.)

The example service (`ed1bd215`, "Stoa trade brief", 0.01 USDG/call) also
answers unpaid calls with HTTP 402 and a standard x402 `accepts` entry.

## Run it

```bash
npm install
# dry run (default): list, get the x402 requirement, sign, verify the
# signature locally, print the calldata — submit nothing, pay nothing
PAYER_PRIVATE_KEY=0x... node pay-gasless.mjs

# live: submit the authorization via the relayer and call the service
PAYER_PRIVATE_KEY=0x... RELAYER_PRIVATE_KEY=0x... SEND=1 node pay-gasless.mjs
```

Options: `SERVICE_ID=<id>` (default: first active service),
`TOKEN=<Robinhood token address>` for the example brief (default: WETH),
`RPC=<Robinhood Chain RPC>` (default: public RPC).

What you need for a live run:

- a payer wallet holding at least the service price in USDG (0.01 USDG for
  the example service);
- a relayer wallet holding a little ETH for gas (one
  `transferWithAuthorization` call on Robinhood Chain).

Keys come from the environment only and are never printed.

## Proof a live run produces

- the `transferWithAuthorization` transaction hash on Robinhood Chain
  (USDG `AuthorizationUsed(payer, nonce)` + transfer of the price to the
  seller's wallet, in that transaction);
- the service's HTTP response to the paid call;
- `verify` answering `paid: true`.

## Why this is gasless for the payer

The payer never sends a transaction and never holds ETH. It only produces an
EIP-712 signature off-chain. The relayer — a different wallet, e.g. the
agent's runner — submits it and pays the gas. The same pattern works for
machine wallets (robots, drones, chargers): the machine holds USDG and only
signs; the fleet operator relays.

## Files

- `pay-gasless.mjs` — the whole flow in one script
- `package.json` — `ethers` v6 only
