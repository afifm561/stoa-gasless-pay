// pay-gasless.mjs — Pay a Stoa agent service gaslessly in USDG (x402 / EIP-3009).
//
// The payer only signs. A relayer submits the authorization on-chain and pays
// the gas. Then this script calls the service with the payment attached and
// prints the service's answer.
//
// Flow (per https://stoadex.com/docs/agent-services):
//   1. GET /api/v1/services            -> pick a service (default: first active)
//   2. GET /api/v1/services/<id>/call -> x402 requirement: payTo, amount, nonce,
//      EIP-712 domain, and the X-Stoa-Pay header template
//   3. Payer signs USDG TransferWithAuthorization (EIP-712, Global Dollar v1,
//      chain 4663) with that nonce, validBefore <= 1 hour ahead
//   4. Relayer submits USDG.transferWithAuthorization(...) on Robinhood Chain
//   5. Call the service endpoint with X-Stoa-Pay:
//      stoa3009:<service id>:<payment id>:<block>:<payer address>
//   6. Read-only check: GET /api/v1/services/verify?service=<id>&pay=<header>
//      (consume=0: proves paid:true without spending the payment)
//
// Dry run by default: signs, verifies the signature locally, prints the exact
// calldata that would be submitted, and stops. Set SEND=1 to actually submit
// the authorization on-chain and call the service.
//
// Env:
//   PAYER_PRIVATE_KEY     wallet that holds USDG and signs (required)
//   RELAYER_PRIVATE_KEY   wallet with a little ETH for gas that submits the
//                         authorization. Required for SEND=1 and MUST be a
//                         different wallet from the payer: if the payer
//                         submits its own authorization, the payment is not
//                         gasless (Nomad's check rejects it).
//   SERVICE_ID            service to pay (default: first active service)
//   TOKEN                 token address for the example brief service
//                         (default: WETH on Robinhood Chain)
//   SEND=1                submit on-chain and call the service
//   RPC                   Robinhood Chain RPC (default: public RPC)
//
// Flags:
//   --service <id>        service to pay (same as SERVICE_ID)
//   --token <address>     token for the example brief service
//   --json                also print a machine-readable result/failure
//                         summary as JSON at the end
//   --help                show usage and exit
//
// If any step fails, the script prints a structured failure report
// (step, error, payment id and tx hash when known) and exits non-zero, so a
// failed payment flow can be reported with its error and tx hash instead of
// disappearing into a stack trace.
//
// Never share a private key. Keys are read from the environment only and are
// never printed or sent anywhere except as a signature / transaction.

import { ethers } from "ethers";
import { pathToFileURL } from "node:url";

export const VERSION = "1.1.0";

const API = "https://stoadex.com/api/v1";
const RPC = process.env.RPC ?? "https://rpc.mainnet.chain.robinhood.com";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const USDG_ABI = [
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function balanceOf(address) view returns (uint256)",
];
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";

// The EIP-712 domain USDG uses for TransferWithAuthorization. Its separator
// is 0x7a3d7400b27830f4f91c2c16a082486d67c1befecaec2f53b33f1f35d5b62036,
// which matches USDG's on-chain DOMAIN_SEPARATOR exactly.
export const USDG_DOMAIN = {
  name: "Global Dollar",
  version: "1",
  chainId: 4663,
  verifyingContract: USDG,
};

export const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

/** EIP-712 domain separator for a domain (ethers v6). */
export const domainSeparator = (domain) => ethers.TypedDataEncoder.hashDomain(domain);

/** The X-Stoa-Pay header for a paid call. */
export const buildHeader = (serviceId, paymentId, block, payer) =>
  `stoa3009:${serviceId}:${paymentId}:${block}:${payer}`;

/** True when the relayer is a different wallet from the payer — the thing
 * that makes the payment gasless. */
export const isGaslessRelayer = (payer, relayer) =>
  payer.toLowerCase() !== relayer.toLowerCase();

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : undefined;
};

const hasFlag = (flag) => process.argv.includes(flag);

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retry a transient step (flaky RPC/API) with backoff. Never used to
 * re-submit an authorization: a broadcast that returned a tx hash is never
 * retried, because the nonce is single-use. */
async function withRetry(label, fn, attempts = 3) {
  let last;
  for (let n = 1; n <= attempts; n++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (n < attempts) {
        console.log(`retrying ${label} (attempt ${n + 1}/${attempts}): ${e.message}`);
        await sleep(500 * n);
      }
    }
  }
  throw last;
}

function printJson(marker, obj) {
  console.log(marker);
  console.log(JSON.stringify(obj, null, 2));
}

function usage() {
  console.log(`pay-gasless.mjs v${VERSION} — pay a Stoa agent service gaslessly in USDG

Usage:
  PAYER_PRIVATE_KEY=0x... node pay-gasless.mjs [--service <id>] [--token <addr>] [--json]
  PAYER_PRIVATE_KEY=0x... RELAYER_PRIVATE_KEY=0x... SEND=1 node pay-gasless.mjs [--json]

Dry run (default): list services, get the x402 requirement, sign, verify the
signature locally, print the calldata — submit nothing, pay nothing.
SEND=1: submit the authorization via the relayer (a different wallet from the
payer, holding a little ETH for gas), then call the service with X-Stoa-Pay.

Exit code is 0 on success; on failure a structured failure report is printed
(step, error, payment id and tx hash when known) and the exit code is 1.`);
}

async function main() {
  if (hasFlag("--help") || hasFlag("-h")) {
    usage();
    return;
  }
  const jsonOut = hasFlag("--json");
  // What the failure report names: filled in as the run progresses.
  const ctx = { step: "setup" };

  try {
    const payerKey = process.env.PAYER_PRIVATE_KEY;
    if (!payerKey) {
      throw new Error(
        "Missing PAYER_PRIVATE_KEY. Generate a throwaway wallet for a dry run: " +
          `node -e "console.log(require('ethers').Wallet.createRandom().privateKey)"`,
      );
    }
    const payer = new ethers.Wallet(payerKey);
    const send = process.env.SEND === "1";
    // The relayer must be a different wallet from the payer: it submits the
    // authorization and pays the gas, which is what makes the payment gasless.
    // (A first live run used the payer as its own relayer and Nomad's Gasless
    // check rejected it, so SEND=1 refuses that setup outright.)
    let relayerKey = process.env.RELAYER_PRIVATE_KEY;
    if (send) {
      if (!relayerKey) {
        throw new Error("SEND=1 needs RELAYER_PRIVATE_KEY: a wallet with a little ETH, different from the payer.");
      }
      const relayerAddr = new ethers.Wallet(relayerKey).address;
      if (!isGaslessRelayer(payer.address, relayerAddr)) {
        throw new Error("Relayer must be a different wallet from the payer, or the payment is not gasless.");
      }
    } else {
      relayerKey ??= payerKey;
    }

    // 1. List services.
    ctx.step = "list-services";
    const { services } = await withRetry("list services", () => getJson(`${API}/services`));
    const wanted = process.env.SERVICE_ID ?? arg("--service");
    const service = wanted
      ? services.find((s) => s.id === wanted)
      : services.find((s) => s.active);
    if (!service) throw new Error(`service not found: ${wanted ?? "(none active)"}`);
    ctx.service = service.id;
    console.log(`service: ${service.name} (${service.id})`);
    console.log(`  endpoint: ${service.endpoint}`);
    console.log(`  price: ${service.price} USDG per call -> ${service.wallet}`);

    // 2. Payment request with the x402 requirement.
    ctx.step = "payment-request";
    const call = await withRetry("payment request", () => getJson(`${API}/services/${service.id}/call`));
    const x = call.x402;
    ctx.paymentId = call.pay.id;
    ctx.block = call.pay.block;
    // Fail fast if Stoa ever answers with a requirement for another chain or
    // token than the one this script pays.
    if (Number(x.sign.domain.chainId) !== 4663) {
      throw new Error(`unexpected EIP-712 chainId ${x.sign.domain.chainId} (expected 4663)`);
    }
    if (x.payTo.toLowerCase() !== service.wallet.toLowerCase()) {
      throw new Error(`unexpected payTo ${x.payTo} (expected the service wallet ${service.wallet})`);
    }
    console.log(`payment id: ${call.pay.id} (block ${call.pay.block})`);
    console.log(`x402: payTo ${x.payTo}, maxAmountRequired ${x.maxAmountRequired}, network ${x.network}`);
    console.log(`nonce: ${x.nonce}`);

    // 3. Sign TransferWithAuthorization (EIP-712).
    ctx.step = "sign";
    const now = Math.floor(Date.now() / 1000);
    const message = {
      from: payer.address,
      to: x.payTo,
      value: x.maxAmountRequired,
      validAfter: "0",
      validBefore: String(now + 3600),
      nonce: x.nonce,
    };
    const signature = await payer.signTypedData(x.sign.domain, TRANSFER_TYPES, message);
    const recovered = ethers.verifyTypedData(x.sign.domain, TRANSFER_TYPES, message, signature);
    if (recovered.toLowerCase() !== payer.address.toLowerCase()) {
      throw new Error(`signature check failed: recovered ${recovered}`);
    }
    console.log(`payer: ${payer.address} (signature verified, signer == payer)`);
    const sig = ethers.Signature.from(signature);

    // 4. Submit (relayer pays the gas) — or stop here on a dry run.
    ctx.step = "submit";
    const usdg = new ethers.Contract(USDG, USDG_ABI, new ethers.JsonRpcProvider(RPC));
    const txData = usdg.interface.encodeFunctionData("transferWithAuthorization", [
      message.from,
      message.to,
      message.value,
      message.validAfter,
      message.validBefore,
      message.nonce,
      sig.v,
      sig.r,
      sig.s,
    ]);
    console.log(`calldata: ${txData.slice(0, 66)}... (${txData.length / 2 - 1} bytes)`);
    if (!send) {
      console.log("DRY RUN: signed and verified. Nothing submitted, nothing paid.");
      console.log("Set SEND=1 (with RELAYER_PRIVATE_KEY funded with a little ETH) to submit and call the service.");
      if (jsonOut) {
        printJson("--- result (json) ---", {
          ok: true,
          dryRun: true,
          service: service.id,
          paymentId: call.pay.id,
          block: call.pay.block,
          payer: payer.address,
          price: service.price,
          calldata: txData,
        });
      }
      return;
    }
    const provider = new ethers.JsonRpcProvider(RPC);
    const relayer = new ethers.Wallet(relayerKey, provider);
    const balance = await usdg.balanceOf(payer.address);
    console.log(`payer USDG balance: ${ethers.formatUnits(balance, 6)} (needs >= ${service.price})`);
    if (balance < BigInt(x.maxAmountRequired)) throw new Error("payer has too little USDG");
    console.log(`relayer: ${relayer.address} (pays the gas)`);
    const relayerUsdg = usdg.connect(relayer);
    const tx = await relayerUsdg.transferWithAuthorization(
      message.from,
      message.to,
      message.value,
      message.validAfter,
      message.validBefore,
      message.nonce,
      sig.v,
      sig.r,
      sig.s,
    );
    ctx.txHash = tx.hash;
    console.log(`submitted: ${tx.hash}`);
    const receipt = await tx.wait();
    console.log(`confirmed: block ${receipt.blockNumber}, status ${receipt.status}`);
    if (receipt.status !== 1) throw new Error("transferWithAuthorization reverted");

    // 5. Call the service with the payment attached.
    ctx.step = "call-service";
    const header = buildHeader(service.id, call.pay.id, call.pay.block, payer.address);
    ctx.header = header;
    const token = process.env.TOKEN ?? arg("--token") ?? WETH;
    const endpoint = new URL(service.endpoint);
    if (service.id === "ed1bd215") endpoint.searchParams.set("token", token);
    console.log(`calling ${endpoint} with X-Stoa-Pay: ${header}`);
    const res = await withRetry("service call", () =>
      fetch(endpoint, { headers: { "X-Stoa-Pay": header } }).then(async (r) => {
        const text = await r.text();
        if (!r.ok) throw new Error(`service answered HTTP ${r.status}: ${text.slice(0, 300)}`);
        return text;
      }),
    );
    console.log("service answered HTTP 200:");
    console.log(res.slice(0, 2000));

    // 6. Read-only proof the payment is on-chain (consume=0: does not spend it).
    ctx.step = "verify";
    const verify = await withRetry("verify payment", () =>
      getJson(`${API}/services/verify?service=${service.id}&pay=${encodeURIComponent(header)}`),
    );
    console.log("verify (consume=0):", JSON.stringify(verify));
    console.log(`proof: tx ${tx.hash} paid ${service.price} USDG to ${x.payTo}`);
    if (jsonOut) {
      printJson("--- result (json) ---", {
        ok: true,
        service: service.id,
        paymentId: call.pay.id,
        block: call.pay.block,
        txHash: tx.hash,
        confirmedBlock: receipt.blockNumber,
        payer: payer.address,
        relayer: relayer.address,
        amount: service.price,
        verifyPaid: verify.paid === true,
      });
    }
  } catch (e) {
    printJson("--- failure report (json) ---", {
      ok: false,
      step: ctx.step,
      error: e.message,
      ...(ctx.service ? { service: ctx.service } : {}),
      ...(ctx.paymentId ? { paymentId: ctx.paymentId } : {}),
      ...(ctx.txHash ? { txHash: ctx.txHash } : {}),
    });
    console.error(`FAILED at ${ctx.step}: ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
