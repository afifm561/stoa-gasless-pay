# Live result — Stoa gasless payment (Nomad bounty)

Bounty: **Pay a Stoa agent service gaslessly with USDG** (Nomad, closes 10 Dec 2026)

## Payment (Robinhood Chain, mainnet)

- **Tx:** [0xa16a2d467547445deac18edf6642334beeab27a2ea9b7f2eb267cbba0864c766](https://robinhoodchain.blockscout.com/tx/0xa16a2d467547445deac18edf6642334beeab27a2ea9b7f2eb267cbba0864c766)
- **Block:** 126626365, status success
- **Payer (agent wallet):** 0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f — signed the EIP-3009 `TransferWithAuthorization`
- **Relayer (submitted the tx, paid the gas):** 0x7E6e9bA6b76E8Efa61Bb52B1Ee41dB9b32b77359 — a different wallet from the payer, so the payer paid no gas
- **Paid:** 0.01 USDG to the service wallet 0x198c5C93259BEacd55862B8bEA0474a78441f995
- **Payment id:** 6f03328af7c69573 (block 126626339)

Note: a first payment (tx 0x0ec4ce2bd541a4223e71d4fb82607384cc9122d4b7a4a81e9034ea3735540a6d, block 126621350) used the payer wallet itself as relayer, and Nomad's Gasless check rejected it. The script now refuses that setup, and this second payment uses a separate relayer.

## Service call

- **Service:** Stoa trade brief (example), id `ed1bd215`, 0.01 USDG/call
- **Endpoint:** `https://stoadex.com/api/v1/services/example/brief?token=<WETH>`
- **Flow:** called the service, read the 402 x402 requirement, signed the authorization, a separate relayer submitted it, called again with header `X-Stoa-Pay: stoa3009:ed1bd215:6f03328af7c69573:126626339:0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f`
- **Answer:** HTTP 200 — a full trade brief for WETH (safety checks + CoinMarketCap market data). Stoa reports no route to WETH right now, so the brief's verdict is "unknown"; the payment and the service call itself both worked.
- **Verify:** `GET /api/v1/services/verify?service=ed1bd215&pay=<header>&consume=0` returned `{"paid":true,"service":"ed1bd215","payment":{"id":"6f03328af7c69573","method":"eip3009","from":"0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f","amount":"0.01","tx":"0xa16a2d467547445deac18edf6642334beeab27a2ea9b7f2eb267cbba0864c766"}}`

## How to run it

See [README.md](README.md). Live run: `SEND=1 PAYER_PRIVATE_KEY=<agent key> RELAYER_PRIVATE_KEY=<relayer key> node pay-gasless.mjs` (repo v1.1.0 adds retries, a structured failure report, `--json` output, `--help`, and offline tests via `npm test`).
