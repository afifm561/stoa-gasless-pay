// Offline tests for pay-gasless.mjs — no network, no keys, no chain.
// Run with: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import {
  USDG_DOMAIN,
  TRANSFER_TYPES,
  domainSeparator,
  buildHeader,
  isGaslessRelayer,
} from "../pay-gasless.mjs";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

// The domain separator USDG reports on-chain (DOMAIN_SEPARATOR).
const ON_CHAIN_SEPARATOR = "0x7a3d7400b27830f4f91c2c16a082486d67c1befecaec2f53b33f1f35d5b62036";

test("EIP-712 domain separator matches USDG on-chain", () => {
  assert.equal(USDG_DOMAIN.name, "Global Dollar");
  assert.equal(USDG_DOMAIN.version, "1");
  assert.equal(USDG_DOMAIN.chainId, 4663);
  assert.equal(USDG_DOMAIN.verifyingContract, USDG);
  assert.equal(domainSeparator(USDG_DOMAIN), ON_CHAIN_SEPARATOR);
});

test("TransferWithAuthorization signs and recovers to the payer", async () => {
  // Fixed test key — never a real wallet.
  const payer = new ethers.Wallet("0x0000000000000000000000000000000000000000000000000000000000000001");
  const message = {
    from: payer.address,
    to: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
    value: 10000,
    validAfter: "0",
    validBefore: String(Math.floor(Date.now() / 1000) + 3600),
    nonce: "0x8a8b7114d4eca8ed69ad9564102cdcd87eadf1bbd93d0602bce112ce7a519a3d",
  };
  const signature = await payer.signTypedData(USDG_DOMAIN, TRANSFER_TYPES, message);
  const recovered = ethers.verifyTypedData(USDG_DOMAIN, TRANSFER_TYPES, message, signature);
  assert.equal(recovered.toLowerCase(), payer.address.toLowerCase());

  // The signed authorization encodes to transferWithAuthorization calldata.
  const iface = new ethers.Interface([
    "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  ]);
  const sig = ethers.Signature.from(signature);
  const data = iface.encodeFunctionData("transferWithAuthorization", [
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
  assert.equal(data.slice(0, 10), "0xe3ee160e");
  // 4-byte selector + 9 ABI words (292 bytes total, as the dry run prints).
  assert.equal(data.length, 2 + 292 * 2);
});

test("X-Stoa-Pay header format", () => {
  assert.equal(
    buildHeader("ed1bd215", "6f03328af7c69573", 126626339, "0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f"),
    "stoa3009:ed1bd215:6f03328af7c69573:126626339:0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f",
  );
});

test("relayer must differ from the payer (case-insensitive)", () => {
  const payer = "0x2921aEEe4818b5439af4b7eA25095ED8c94C9c8f";
  assert.equal(isGaslessRelayer(payer, payer.toLowerCase()), false);
  assert.equal(isGaslessRelayer(payer, "0x7E6e9bA6b76E8Efa61Bb52B1Ee41dB9b32b77359"), true);
});

test("TransferWithAuthorization field order matches EIP-3009", () => {
  assert.deepEqual(
    TRANSFER_TYPES.TransferWithAuthorization.map((f) => f.name),
    ["from", "to", "value", "validAfter", "validBefore", "nonce"],
  );
});
