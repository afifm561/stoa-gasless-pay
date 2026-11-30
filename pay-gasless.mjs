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
// Never share a private key. Keys are read from the environment only and are
// never printed or sent anywhere except as a signature / transaction.

import { ethers } from "ethers";

const API = "https://stoadex.com/api/v1";
const RPC = process.env.RPC ?? "https://rpc.mainnet.chain.robinhood.com";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const USDG_ABI = [
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function balanceOf(address) view returns (uint256)",
];
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : undefined;
};

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const payerKey = process.env.PAYER_PRIVATE_KEY;
  if (!payerKey) {
    console.error("Missing PAYER_PRIVATE_KEY. Generate a throwaway wallet for a dry run:");
    console.error("  node -e \"console.log(require('ethers').Wallet.createRandom().privateKey)\"");
    process.exit(1);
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
      console.error("SEND=1 needs RELAYER_PRIVATE_KEY: a wallet with a little ETH, different from the payer.");
      process.exit(1);
    }
    if (new ethers.Wallet(relayerKey).address.toLowerCase() === payer.address.toLowerCase()) {
      console.error("Relayer must be a different wallet from the payer, or the payment is not gasless.");
      process.exit(1);
    }
  } else {
    relayerKey ??= payerKey;
  }

  // 1. List services.
  const { services } = await getJson(`${API}/services`);
  const wanted = process.env.SERVICE_ID ?? arg("--service");
  const service = wanted
    ? services.find((s) => s.id === wanted)
    : services.find((s) => s.active);
  if (!service) throw new Error(`service not found: ${wanted ?? "(none active)"}`);
  console.log(`service: ${service.name} (${service.id})`);
  console.log(`  endpoint: ${service.endpoint}`);
  console.log(`  price: ${service.price} USDG per call -> ${service.wallet}`);

  // 2. Payment request with the x402 requirement.
  const call = await getJson(`${API}/services/${service.id}/call`);
  const x = call.x402;
  console.log(`payment id: ${call.pay.id} (block ${call.pay.block})`);
  console.log(`x402: payTo ${x.payTo}, maxAmountRequired ${x.maxAmountRequired}, network ${x.network}`);
  console.log(`nonce: ${x.nonce}`);

  // 3. Sign TransferWithAuthorization (EIP-712).
  const now = Math.floor(Date.now() / 1000);
  const message = {
    from: payer.address,
    to: x.payTo,
    value: x.maxAmountRequired,
    validAfter: "0",
    validBefore: String(now + 3600),
    nonce: x.nonce,
  };
  const types = {
    TransferWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  };
  const signature = await payer.signTypedData(x.sign.domain, types, message);
  const recovered = ethers.verifyTypedData(x.sign.domain, types, message, signature);
  if (recovered.toLowerCase() !== payer.address.toLowerCase()) {
    throw new Error(`signature check failed: recovered ${recovered}`);
  }
  console.log(`payer: ${payer.address} (signature verified, signer == payer)`);
  const sig = ethers.Signature.from(signature);

  // 4. Submit (relayer pays the gas) — or stop here on a dry run.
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
  console.log(`submitted: ${tx.hash}`);
  const receipt = await tx.wait();
  console.log(`confirmed: block ${receipt.blockNumber}, status ${receipt.status}`);
  if (receipt.status !== 1) throw new Error("transferWithAuthorization reverted");

  // 5. Call the service with the payment attached.
  const header = x.header["X-Stoa-Pay"].replace("<payer address>", payer.address);
  const token = process.env.TOKEN ?? arg("--token") ?? WETH;
  const endpoint = new URL(service.endpoint);
  if (service.id === "ed1bd215") endpoint.searchParams.set("token", token);
  console.log(`calling ${endpoint} with X-Stoa-Pay: ${header}`);
  const res = await fetch(endpoint, { headers: { "X-Stoa-Pay": header } });
  const body = await res.text();
  console.log(`service answered HTTP ${res.status}:`);
  console.log(body.slice(0, 2000));

  // 6. Read-only proof the payment is on-chain (consume=0: does not spend it).
  const verify = await getJson(
    `${API}/services/verify?service=${service.id}&pay=${encodeURIComponent(header)}`,
  );
  console.log("verify (consume=0):", JSON.stringify(verify));
  console.log(`proof: tx ${tx.hash} paid ${service.price} USDG to ${x.payTo}`);
}

main().catch((e) => {
  console.error(`FAILED: ${e.message}`);
  process.exit(1);
});
