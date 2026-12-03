// Canned vendor responses in the shapes whale's parsers accept (src/quotes.ts, src/aggregators/shared.ts).
// respond() is pure, so the loopback mock server and the in-memory fetch serve the same bytes.
import { readFileSync } from "node:fs";
import { mockOut, tokenAt } from "./market.mjs";

const ALLOWANCE_HOLDER = "0x0000000000001fF3684f28c67538d4D072C22734";
const KYBER_ROUTER = "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5";
const LIFI_DIAMOND = "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE";
const VELORA_AUGUSTUS = "0x6a000f20005980200259b80c5102003040001068";

// Real 0x calldata runs 1 to 3 KB. Nothing in the dry-run path decodes it, so its length is what matters.
const ZEROX_DATA = `0x2213bc0b${"0000000000000000000000000000000000000000000000000000000000000020".repeat(40)}`;
// A captured LI.FI GenericSwapFacetV3 calldata, so lifiSignable decodes real bytes as it would in production.
const LIFI_DATA = (() => {
  try {
    const captured = JSON.parse(readFileSync(new URL("../../signer/vectors/lifi-quotes.json", import.meta.url), "utf8"));
    return captured.quotes.find((quote) => typeof quote.data === "string")?.data ?? "0x";
  } catch {
    return "0x";
  }
})();

const json = (key, value, status = 200) => ({ status, key, body: JSON.stringify(value) });
const minus = (amount, bps) => ((BigInt(amount) * (10_000n - BigInt(bps))) / 10_000n).toString();
const symbolOf = (address) => tokenAt(address).symbol ?? "TKN";

function zeroEx(q, quote) {
  const sellToken = q.get("sellToken");
  const buyToken = q.get("buyToken");
  const sellAmount = q.get("sellAmount");
  const buyAmount = mockOut("zeroex", sellToken, buyToken, sellAmount);
  const body = {
    allowanceTarget: ALLOWANCE_HOLDER,
    blockNumber: "23456789",
    buyAmount,
    buyToken,
    fees: { integratorFee: null, zeroExFee: { amount: minus(buyAmount, 9_985), token: buyToken, type: "volume" }, gasFee: null },
    gas: "215000",
    gasPrice: "8000000",
    issues: { allowance: null, balance: null, simulationIncomplete: false, invalidSourcesPassed: [] },
    liquidityAvailable: true,
    minBuyAmount: minus(buyAmount, Number(q.get("slippageBps") ?? 100)),
    route: {
      fills: [
        { from: sellToken, to: buyToken, source: "Uniswap_V3", proportionBps: "6000" },
        { from: sellToken, to: buyToken, source: "Aerodrome_V3", proportionBps: "4000" },
      ],
      tokens: [
        { address: sellToken, symbol: symbolOf(sellToken) },
        { address: buyToken, symbol: symbolOf(buyToken) },
      ],
    },
    sellAmount,
    sellToken,
    tokenMetadata: { buyToken: { buyTaxBps: "0", sellTaxBps: "0" }, sellToken: { buyTaxBps: "0", sellTaxBps: "0" } },
    totalNetworkFee: "1720000000000",
    zid: "0x5a0e5a0e5a0e5a0e5a0e5a0e",
  };
  if (quote) body.transaction = { to: ALLOWANCE_HOLDER, data: ZEROX_DATA, gas: "215000", gasPrice: "8000000", value: "0" };
  return json(`0x ${quote ? "quote" : "price"}`, body);
}

function kyber(q, slug) {
  const tokenIn = q.get("tokenIn");
  const tokenOut = q.get("tokenOut");
  const amountIn = q.get("amountIn");
  const amountOut = mockOut("kyberswap", tokenIn, tokenOut, amountIn);
  const hop = (pool, exchange, share) => ({
    pool,
    tokenIn,
    tokenOut,
    swapAmount: ((BigInt(amountIn) * BigInt(share)) / 100n).toString(),
    amountOut: ((BigInt(amountOut) * BigInt(share)) / 100n).toString(),
    exchange,
    poolType: exchange,
    poolExtra: { fee: 500, feePrecision: 1_000_000, blockNumber: 23456789 },
    extra: { nSqrtRx96: "1461446703485210103287273052203988822378723970341", tickSpacing: 10 },
  });
  return json(`kyber ${slug} routes`, {
    code: 0,
    message: "successfully",
    data: {
      routeSummary: {
        tokenIn,
        amountIn,
        amountInUsd: "100.01",
        tokenOut,
        amountOut,
        amountOutUsd: "99.87",
        gas: "184000",
        gasPrice: "8000000",
        gasUsd: "0.0042",
        l1FeeUsd: "0.0001",
        extraFee: { feeAmount: "0", chargeFeeBy: "", isInBps: false, feeReceiver: "" },
        route: [[hop("0xd0b53d9277642d899df5c87a3966a349a798f224", "uniswapv3", 70)], [hop("0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59", "aerodrome-cl", 30)]],
        routeID: "c3ab4d7e-6b1e-4a63-a2b4-bench",
        checksum: "11795613413417012270",
        timestamp: 1764763200,
        routerAddress: KYBER_ROUTER,
      },
      routerAddress: KYBER_ROUTER,
    },
    requestId: "bench-kyber",
  });
}

function oneInch(q) {
  return json("1inch quote", { dstAmount: mockOut("oneinch", q.get("src"), q.get("dst"), q.get("amount")) });
}

function velora(q) {
  const srcToken = q.get("srcToken");
  const destToken = q.get("destToken");
  const srcAmount = q.get("amount");
  const destAmount = mockOut("velora", srcToken, destToken, srcAmount);
  return json("velora prices", {
    priceRoute: {
      blockNumber: 23456789,
      network: Number(q.get("network")),
      srcToken,
      srcDecimals: Number(q.get("srcDecimals")),
      srcAmount,
      destToken,
      destDecimals: Number(q.get("destDecimals")),
      destAmount,
      bestRoute: [{ percent: 100, swaps: [{ srcToken, srcDecimals: 6, destToken, destDecimals: 18, swapExchanges: [{ exchange: "UniswapV3", srcAmount, destAmount, percent: 100, poolAddresses: ["0xd0b53d9277642d899df5c87a3966a349a798f224"], data: { fee: 500, gasUSD: "0.0051" } }] }] }],
      gasCostUSD: "0.0051",
      gasCost: "121000",
      side: "SELL",
      version: q.get("version"),
      contractAddress: VELORA_AUGUSTUS,
      tokenTransferProxy: VELORA_AUGUSTUS,
      contractMethod: "swapExactAmountIn",
      partnerFee: 0,
      srcUSD: "100.0100",
      destUSD: "99.8800",
      partner: "anon",
      maxImpactReached: false,
      hmac: "b3bc7e3f0f3b3a5e1d5c2f6a0e4f6b1c8d9a0b1c",
    },
  });
}

function lifi(q) {
  const fromToken = q.get("fromToken");
  const toToken = q.get("toToken");
  const fromAmount = q.get("fromAmount");
  const toAmount = mockOut("lifi", fromToken, toToken, fromAmount);
  const chainId = Number(q.get("fromChain"));
  const token = (address) => ({ address, chainId, symbol: symbolOf(address), decimals: tokenAt(address).decimals, priceUSD: String(Number(tokenAt(address).usdMicro) / 1e6) });
  const estimate = {
    tool: "sushiswap",
    fromAmount,
    toAmount,
    toAmountMin: minus(toAmount, 50),
    approvalAddress: LIFI_DIAMOND,
    executionDuration: 0,
    feeCosts: [{ name: "LIFI Fixed Fee", percentage: "0.0025", token: token(fromToken), amount: "250000", amountUSD: "0.25", included: true }],
    gasCosts: [{ type: "SEND", price: "8000000", estimate: "300000", limit: "390000", amount: "2400000000000", amountUSD: "0.0072", token: token(toToken) }],
  };
  const action = { fromToken: token(fromToken), fromAmount, toToken: token(toToken), fromChainId: chainId, toChainId: chainId, slippage: Number(q.get("slippage")), fromAddress: q.get("fromAddress"), toAddress: q.get("fromAddress") };
  return json("lifi quote", {
    type: "lifi",
    id: "bench-lifi",
    tool: "sushiswap",
    toolDetails: { key: "sushiswap", name: "SushiSwap", logoURI: "" },
    action,
    estimate,
    includedSteps: [{ id: "bench-step", type: "swap", action, estimate, tool: "sushiswap", toolDetails: { key: "sushiswap", name: "SushiSwap", logoURI: "" } }],
    integrator: q.get("integrator") ?? "lifi-api",
    transactionRequest: { to: LIFI_DIAMOND, data: LIFI_DATA, value: "0", chainId, gasPrice: "0x7a1200", gasLimit: "0x5f370", from: q.get("fromAddress") },
  });
}

function jupiter(q) {
  const inputMint = q.get("inputMint");
  const outputMint = q.get("outputMint");
  const inAmount = q.get("amount");
  const outAmount = mockOut("jupiter", inputMint, outputMint, inAmount);
  const slippageBps = Number(q.get("slippageBps") ?? 50);
  const swap = (label, ammKey, share) => ({
    swapInfo: { ammKey, label, inputMint, outputMint, inAmount: ((BigInt(inAmount) * BigInt(share)) / 100n).toString(), outAmount: ((BigInt(outAmount) * BigInt(share)) / 100n).toString(), feeAmount: "0", feeMint: inputMint },
    percent: share,
    bps: share * 100,
  });
  return json("jupiter quote", {
    inputMint,
    inAmount,
    outputMint,
    outAmount,
    otherAmountThreshold: minus(outAmount, slippageBps),
    swapMode: "ExactIn",
    slippageBps,
    platformFee: null,
    priceImpactPct: "0.0003",
    routePlan: [swap("Raydium CLMM", "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv", 60), swap("Whirlpool", "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", 40)],
    contextSlot: 333444555,
    timeTaken: 0.004,
    swapUsdValue: "100.00",
    simplerRouteUsed: false,
  });
}

const EVM_RPC = {
  eth_chainId: (chainId) => `0x${Number(chainId).toString(16)}`,
  eth_blockNumber: () => "0x165ec15",
  eth_getBalance: () => "0xde0b6b3a7640000",
  eth_call: () => `0x${"12".padStart(64, "0")}`,
  eth_gasPrice: () => "0x7a1200",
};
const SOLANA_RPC = {
  getBalance: () => ({ context: { slot: 333444555 }, value: 1_000_000_000 }),
  getParsedTokenAccountsByOwner: () => ({ context: { slot: 333444555 }, value: [] }),
  getLatestBlockhash: () => ({ context: { slot: 333444555 }, value: { blockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi", lastValidBlockHeight: 311111111 } }),
};

function rpc(target, bodyText) {
  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return json(`rpc ${target} unparsed`, { error: "bad json" }, 400);
  }
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  const table = target === "solana" ? SOLANA_RPC : EVM_RPC;
  const replies = calls.map((call) => {
    const handler = typeof call.method === "string" && Object.hasOwn(table, call.method) ? table[call.method] : undefined;
    return handler ? { jsonrpc: "2.0", id: call.id, result: handler(target) } : { jsonrpc: "2.0", id: call.id, error: { code: -32601, message: "not mocked" } };
  });
  return json(`rpc ${target} ${calls.map((call) => call.method).join(",")}`, Array.isArray(parsed) ? replies : replies[0]);
}

export function respond(method, url, bodyText = "") {
  const parsed = new URL(url, "http://mock.invalid");
  const path = parsed.pathname;
  const q = parsed.searchParams;
  if (path === "/0x/swap/allowance-holder/price") return zeroEx(q, false);
  if (path === "/0x/swap/allowance-holder/quote") return zeroEx(q, true);
  const kyberSlug = /^\/kyber\/([^/]+)\/api\/v1\/routes$/.exec(path)?.[1];
  if (kyberSlug) return kyber(q, kyberSlug);
  if (/^\/1inch\/swap\/v6\.1\/\d+\/quote$/.test(path)) return oneInch(q);
  if (path === "/velora/prices") return velora(q);
  if (path === "/lifi/v1/quote") return lifi(q);
  if (path === "/jup/swap/v1/quote") return jupiter(q);
  const rpcTarget = /^\/rpc\/([^/]+)$/.exec(path)?.[1];
  if (rpcTarget && method === "POST") return rpc(rpcTarget, bodyText);
  return json(`unmocked ${method} ${path}`, { error: "not mocked by bench" }, 404);
}
