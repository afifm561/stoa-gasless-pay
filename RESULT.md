# Live result — Stoa gasless payment (Nomad bounty)

Bounty: **Pay a Stoa agent service gaslessly with USDG** (Nomad, closes 10 Dec 2026)

## Payment (Robinhood Chain, mainnet)

- **Tx:** [0x0ec4ce2bd541a4223e71d4fb82607384cc9122d4b7a4a81e9034ea3735540a6d](https://robinhoodchain.blockscout.com/tx/0x0ec4ce2bd541a4223e71d4fb82607384cc9122d4b7a4a81e9034ea3735540a6d)
- **Block:** 126621350, status success
- **Payer (agent wallet):** 0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f
- **Paid:** 0.01 USDG to the service wallet 0x198c5C93259BEacd55862B8bEA0474a78441f995
- **Method:** EIP-3009 `TransferWithAuthorization`, signed by the payer; submitted by the same wallet as relayer (it pays the gas, the payer needs no ETH for the payment itself)
- **Payment id:** 03cf799f7ce12388 (block 126621326)

## Service call

- **Service:** Stoa trade brief (example), id `ed1bd215`, 0.01 USDG/call
- **Endpoint:** `https://stoadex.com/api/v1/services/example/brief?token=<WETH>`
- **Flow:** called the service, read the 402 x402 requirement, signed the authorization, submitted it, called again with header `X-Stoa-Pay: stoa3009:ed1bd215:03cf799f7ce12388:126621326:0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f`
- **Answer:** HTTP 200 — a full trade brief for WETH (safety checks + CoinMarketCap market data). Stoa reports no route to WETH right now, so the brief's verdict is "unknown"; the payment and the service call itself both worked.
- **Verify:** `GET /api/v1/services/verify?service=ed1bd215&pay=<header>&consume=0` returned `{"paid":true,"service":"ed1bd215","payment":{"id":"03cf799f7ce12388","method":"eip3009","from":"0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f","amount":"0.01","tx":"0x0ec4ce2bd541a4223e71d4fb82607384cc9122d4b7a4a81e9034ea3735540a6d"}}`

## How to run it

See [README.md](README.md). Live run: `SEND=1 PAYER_PRIVATE_KEY=<agent key> node pay-gasless.mjs`
