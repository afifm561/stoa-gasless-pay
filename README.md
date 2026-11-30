# Stoa gasless agent-service payment

Pay a [Stoa](https://stoadex.com) agent service **gaslessly in USDG** (x402 /
EIP-3009): the payer only signs, a relayer submits the authorization on-chain
and pays the gas. Then the script calls the service with the payment attached.

Built for the Stoa × Nomad bounty (announced 30 Nov 2026, opens 15:00 UTC):
*200 USDG for 5 builders — build an agent or script that pays a Stoa agent
service gaslessly in USDG.*

```
payer (holds USDG, no ETH)      relayer (holds a little ETH)      Stoa
        |                                |                          |
        |  1. list services              |                          |
        |---------------------------------------------------------->|
        |  2. GET /services/<id>/call -> x402: payTo, amount, nonce |
        |<----------------------------------------------------------|
        |  3. sign TransferWithAuthorization (EIP-712, off-chain)   |
        |                                |                          |
        |  4. authorization -----------> | submit on-chain, pay gas |
        |                                |-------------------------->|
        |                                |  (USDG moves payer -> seller)
        |  5. call service with X-Stoa-Pay: stoa3009:<id>:<pay id>  |
        |---------------------------------------------------------->|
        |  6. verify paid:true (consume=0, read-only)               |
        |<----------------------------------------------------------|
```

## How it works

Per <https://stoadex.com/docs/agent-services> (live, 30 Nov 2026):

1. `GET https://stoadex.com/api/v1/services` lists the paid agent services
   (price per call in USDG, endpoint, paid calls).
2. `GET /api/v1/services/<id>/call` returns a fresh Stoa Pay link **and** an
   x402 block: `payTo`, `maxAmountRequired`, the USDG asset, `network`
   `eip155:4663`, a Stoa-derived `nonce`, and the EIP-712 domain for
   `TransferWithAuthorization` (Global Dollar, v1, chain 4663, USDG contract).
   The script checks the requirement is for chain 4663 and the service's
   wallet before signing anything.
3. The payer signs `TransferWithAuthorization { from, to: payTo,
   value >= price, validAfter: 0, validBefore: <= 1 hour ahead, nonce }`,
   and the script verifies the signature recovers to the payer before going
   any further.
4. Anyone submits `USDG.transferWithAuthorization(...)` on Robinhood Chain —
   the agent's runner or a relayer pays the gas. Stoa never submits or holds
   funds. **The relayer must be a different wallet from the payer** — if the
   payer submits its own authorization, the payment is not gasless, and the
   script refuses that setup for live runs.
5. The service is called with `X-Stoa-Pay:
   stoa3009:<service id>:<payment id>:<block>:<payer address>`.
6. The seller verifies with `GET /api/v1/services/verify?service=<id>&pay=<header>&consume=1`
   — one payment buys one call. (This script checks with `consume=0`, which
   proves the payment without spending it.)

The example service (`ed1bd215`, "Stoa trade brief", 0.01 USDG/call) also
answers unpaid calls with HTTP 402 and a standard x402 `accepts` entry.

Transient API/RPC failures are retried (3 attempts, backoff). An
authorization that was already broadcast is never re-submitted — its nonce
is single-use.

## Run it

```bash
npm install
# dry run (default): list, get the x402 requirement, sign, verify the
# signature locally, print the calldata — submit nothing, pay nothing
PAYER_PRIVATE_KEY=0x... node pay-gasless.mjs

# live: submit the authorization via the relayer and call the service
PAYER_PRIVATE_KEY=0x... RELAYER_PRIVATE_KEY=0x... SEND=1 node pay-gasless.mjs
```

Options: `--service <id>` (same as `SERVICE_ID`, default: first active
service), `--token <Robinhood token address>` for the example brief
(default: WETH), `--json` (also print a machine-readable result summary),
`--help`, `RPC=<Robinhood Chain RPC>` (default: public RPC).

What you need for a live run:

- a payer wallet holding at least the service price in USDG (0.01 USDG for
  the example service);
- a relayer wallet, **different from the payer**, holding a little ETH for
  gas (one `transferWithAuthorization` call on Robinhood Chain).

Keys come from the environment only and are never printed.

## Proof a live run produces

- the `transferWithAuthorization` transaction hash on Robinhood Chain
  (USDG `AuthorizationUsed(payer, nonce)` + transfer of the price to the
  seller's wallet, in that transaction);
- the service's HTTP response to the paid call;
- `verify` answering `paid: true`;
- with `--json`, a machine-readable summary (`service`, `paymentId`,
  `txHash`, `payer`, `relayer`, `verifyPaid`).

See [RESULT.md](RESULT.md) for a real mainnet run.

## If a step fails

The script prints a structured failure report naming the step, the error,
and the payment id / tx hash when known, then exits non-zero:

```json
{
  "ok": false,
  "step": "call-service",
  "error": "service answered HTTP 500: ...",
  "service": "ed1bd215",
  "paymentId": "6f03328af7c69573",
  "txHash": "0xa16a..."
}
```

That is the report the bounty asks for: the error plus the tx hash of the
payment that was made. A payment that was submitted but whose service call
failed is still verifiable with `verify?consume=0`.

## Tests

```bash
npm test   # 5 offline tests, no network, no keys, no chain
```

They check the EIP-712 domain separator against USDG's on-chain value, a
sign/verify round-trip for `TransferWithAuthorization` (including the
`0xe3ee160e` calldata selector), the `X-Stoa-Pay` header format, the
relayer-must-differ rule, and the EIP-3009 field order.

## Why this is gasless for the payer

The payer never sends a transaction and never holds ETH. It only produces an
EIP-712 signature off-chain. The relayer — a different wallet, e.g. the
agent's runner — submits it and pays the gas. The same pattern works for
machine wallets (robots, drones, chargers): the machine holds USDG and only
signs; the fleet operator relays.

## Troubleshooting

- `Missing PAYER_PRIVATE_KEY` — set it in the environment; the key is never
  read from a file or an argument.
- `SEND=1 needs RELAYER_PRIVATE_KEY` / `Relayer must be a different wallet`
  — live runs need a separate funded relayer; see above.
- `payer has too little USDG` — fund the payer with at least the service
  price before running.
- `service not found` — the service id is wrong, or Stoa lists no active
  service right now (`GET /api/v1/services` shows the current list).
- `service answered HTTP 402` after payment — the payment was not accepted
  for that call; the failure report carries the tx hash, and `verify`
  still shows whether the payment landed on-chain.

## Files

- `pay-gasless.mjs` — the whole flow in one script
- `test/pay-gasless.test.mjs` — offline tests (`npm test`)
- `package.json` — `ethers` v6 only
- `RESULT.md` — the live mainnet run behind the bounty entry
