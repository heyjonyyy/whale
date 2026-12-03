// tx-build: the CPU of building and checking a transaction for signing, with no network and no key.
// Policy rows go through withPolicy() around a signer that returns at once, which is the exact production check path.
import "../lib/net-guard.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TAKER_EVM, TOKENS } from "../lib/market.mjs";
import { context, dist, emit, measureAsync, row, rootImport } from "../lib/common.mjs";

const { root, runs } = context();
const { loadConfig } = await dist(root, "src/config.js");
const { withPolicy } = await dist(root, "src/managed-signer.js");
const { SETTLER, kyberData, zeroExData } = await dist(root, "test/fixtures.js");
const { actionHash, buildOrder, cappedLimitPx, tradeActions } = await dist(root, "src/hyperliquid.js");
const { assertJupiterTransaction } = await dist(root, "src/signing-policy/jupiter.js");
const { serializeEvmRequest } = await dist(root, "src/signatures.js");
const { selectCoins, unsignedTransaction } = await dist(root, "src/bitcoin/plan.js");
const { destinationScript } = await dist(root, "src/bitcoin/wallet.js");
const { VersionedTransaction } = await rootImport(root, "@solana/web3.js");

const ALLOWANCE_HOLDER = "0x0000000000001fF3684f28c67538d4D072C22734";
const KYBER_ROUTER = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
const STRANGER = "0x9999999999999999999999999999999999999999";
const config = loadConfig({
  ROUTER_ALLOWLIST_JSON: JSON.stringify({ 8453: [ALLOWANCE_HOLDER, KYBER_ROUTER] }),
  ZEROX_SETTLER_ALLOWLIST_JSON: JSON.stringify({ 8453: [SETTLER] }),
  MAX_USD_PER_TRADE: "20",
  DAILY_USD_CAP: "100",
  MAX_PERP_LEVERAGE: "3",
});
const jupiter = JSON.parse(readFileSync(join(root, "test/fixtures/jupiter/usdc-sol-shared.json"), "utf8"));
const signer = (evm, solana) =>
  withPolicy({ backend: "keystore", evmAddress: () => evm, solanaAddress: () => solana, signEvm: async () => "0x", signSolana: async (bytes) => bytes, signHyperliquid: async () => ({ r: "0x01", s: "0x02", v: 27 }) }, config);
const policy = signer(TAKER_EVM, jupiter.request.userPublicKey);

const terms = (recipient) => ({ recipient, buyToken: TOKENS.baseWeth.address, minOut: 33_000_000_000_000_000n, sellToken: TOKENS.baseUsdc.address, sellAmount: 100_000_000n });
const evmInput = (to, data) => ({ chainId: 8453, to, data, value: 0n, gas: 300_000n, nonce: 7, maxFeePerGas: 100_000_000n, maxPriorityFeePerGas: 1_000_000n, purpose: "swap" });
const zeroEx = (recipient) => evmInput(ALLOWANCE_HOLDER, zeroExData("0x01", terms(recipient), { token: TOKENS.baseUsdc.address, amount: 100_000_000n }));
const kyber = (recipient) => evmInput(KYBER_ROUTER, kyberData("0x01", terms(recipient)));
const solanaBytes = Buffer.from(jupiter.transaction, "base64");
const quote = jupiter.quote;
const quoteLayer = () =>
  assertJupiterTransaction(VersionedTransaction.deserialize(solanaBytes), { owner: jupiter.request.userPublicKey, sellToken: quote.inputMint, buyToken: quote.outputMint, sellAmount: quote.inAmount, minOut: BigInt(quote.otherAmountThreshold), quote });
const market = { market: "perp", coin: "ETH", assetIndex: 1, maxLeverage: 25 };
const perpActions = () => tradeActions(market, buildOrder({ asset: 1, isBuy: true, limitPx: cappedLimitPx(3000, true, 50), size: 0.0036 }), 3, { side: "flat" });
const own = destinationScript("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", "bitcoin");
const to = destinationScript("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", "bitcoin");
const utxos = ["a", "b", "c", "d"].map((tag, index) => ({ txid: tag.repeat(64), vout: index, sats: BigInt(60_000 + index * 25_000), confirmed: true }));

const throws = async (fn) => {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
};

// Inputs are built once, outside the timed region. Each op has a timed body and, where the op can refuse,
// a negative control that must refuse, so a no-op cannot pass.
const zeroExOk = zeroEx(TAKER_EVM);
const kyberOk = kyber(TAKER_EVM);
const order = perpActions()[1];
const ops = [
  ["evm-policy-0x", () => policy.signEvm(zeroExOk), () => policy.signEvm(zeroEx(STRANGER)), `withPolicy.signEvm: fee + assertEvmSigning on ${(zeroExOk.data.length - 2) / 2}-byte 0x AllowanceHolder.exec calldata`],
  ["evm-policy-kyber", () => policy.signEvm(kyberOk), () => policy.signEvm(kyber(STRANGER)), `withPolicy.signEvm on ${(kyberOk.data.length - 2) / 2}-byte KyberSwap calldata`],
  ["evm-serialize", () => serializeEvmRequest(zeroExOk), null, "serializeEvmRequest, the unsigned EIP-1559 bytes sent to Turnkey"],
  ["sol-policy-jupiter", () => policy.signSolana(solanaBytes), () => signer(TAKER_EVM, TOKENS.sol.address).signSolana(solanaBytes), `withPolicy.signSolana: deserialize + assertSolanaSigning on a captured ${solanaBytes.length}-byte Jupiter tx`],
  ["sol-quote-layer", quoteLayer, null, "VersionedTransaction.deserialize + assertJupiterTransaction"],
  ["hl-order-build", () => perpActions().forEach((action) => policy.checkHyperliquid(action)), () => policy.checkHyperliquid(buildOrder({ asset: 1, isBuy: true, limitPx: 3015, size: 1 })), "buildOrder + tradeActions + assertHyperliquidSigning"],
  ["hl-action-hash", () => actionHash(order, null, 1_764_763_200_000, null), null, "msgpack + keccak of the order action"],
  ["btc-plan-build", () => unsignedTransaction(selectCoins(utxos, to, 100_000n, own, 3, { maxInputs: 3, maxFeeSats: 10_000n }).plan, own), null, "selectCoins + unsignedTransaction, 4 utxos"],
];

const warmup = 200;
const n = runs ?? 2000;
const rows = [];
for (const [name, body, refused, detail] of ops) {
  let failure = (await throws(body)) ? "the valid input was refused" : null;
  if (refused && !(await throws(refused))) failure ??= "the negative control was not refused";
  let errors = 0;
  const samples = await measureAsync(async () => {
    try {
      await body();
    } catch {
      errors += 1;
    }
  }, { warmup, n });
  rows.push(row(name, "us", samples, { errors, work: failure ? `FAIL ${failure}` : "ok", detail, warmup }));
}
emit({ rows, notes: ["Bitcoin has no TypeScript signing path; whale-signer (Rust) signs it, so btc-plan-build is the TS share"] });
