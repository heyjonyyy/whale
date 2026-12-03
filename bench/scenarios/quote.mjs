// quote-fanout: raceProviderQuotes in-process, over loopback to the mock and over an in-memory fetch,
// plus the route-selection functions on their own.
import "../lib/net-guard.mjs";
import { BASE, EVM_QUOTE, SOLANA, SOL_QUOTE, TAKER_EVM, TOKENS, mockOut } from "../lib/market.mjs";
import { respond } from "../lib/vendors.mjs";
import { context, countOf, dist, emit, measureAsync, measureSync, mockCounts, row, vendorEnv } from "../lib/common.mjs";

const { root, mock, runs } = context();
const { loadConfig } = await dist(root, "src/config.js");
const { chooseQuote, chooseSignableQuote, raceProviderQuotes } = await dist(root, "src/aggregators.js");
const { pickRoute, planRoutes } = await dist(root, "src/routing.js");
const config = loadConfig(await vendorEnv(root, mock));

const evmHop = { sellAddress: EVM_QUOTE.sell.address, buyAddress: EVM_QUOTE.buy.address, sellAmount: EVM_QUOTE.sellAmount, chain: BASE, sellDecimals: 6, taker: TAKER_EVM };
const evmReference = { spentUsd: 100, priceUsd: 3000, decimals: 18 };
const solHop = { sellAddress: SOL_QUOTE.sell.address, buyAddress: SOL_QUOTE.buy.address, sellAmount: SOL_QUOTE.sellAmount, chain: SOLANA, sellDecimals: 6 };
const solReference = { spentUsd: 100, priceUsd: 150, decimals: 9 };

// The in-memory fetch serves the mock's bytes from a cache, so the timed region holds whale's work and a Response, not the mock's.
const served = new Map();
const memoryFetch = async (input, init) => {
  const url = String(input);
  let reply = served.get(url);
  if (!reply) {
    reply = respond(init?.method ?? "GET", url, init?.body ? String(init.body) : "");
    served.set(url, reply);
  }
  return new Response(reply.body, { status: reply.status, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(reply.body)) } });
};

let captured = [];
const capture = (quotes) => {
  captured = [...quotes];
  return chooseQuote(quotes);
};

async function raceRow(name, hop, reference, fetchImpl, { warmup, n, unit, detail }) {
  const winners = new Set();
  let errors = 0;
  let failure = null;
  const samples = await measureAsync(async () => {
    const quote = await raceProviderQuotes(config, hop, reference, fetchImpl, capture);
    const want = quote.provider ? mockOut(quote.provider, hop.sellAddress, hop.buyAddress, hop.sellAmount) : null;
    winners.add(quote.provider);
    if (!quote.provider || quote.buyAmount !== want || quote.priceImpactPct === null) {
      errors += 1;
      failure ??= `got ${quote.provider} ${quote.buyAmount}, want ${want}`;
    }
  }, { warmup, n });
  if (winners.size > 1) failure ??= `winner changed between iterations: ${[...winners].join(",")}`;
  const scaled = unit === "ms" ? samples.map((us) => us / 1000) : samples;
  return row(name, unit, scaled, { errors, work: failure ? `FAIL ${failure}` : "ok", detail: `${detail}, winner ${[...winners].join(",")}`, warmup });
}

const loop = { warmup: 20, n: runs ?? 200 };
const memory = { warmup: 200, n: runs ?? 2000 };
const rows = [
  await raceRow("quote-evm-loopback", evmHop, evmReference, fetch, { ...loop, unit: "ms", detail: "base USDC->WETH, 0x+1inch+kyber+velora+lifi over loopback" }),
  await raceRow("quote-sol-loopback", solHop, solReference, fetch, { ...loop, unit: "ms", detail: "solana USDC->SOL, jupiter over loopback" }),
  await raceRow("quote-evm-inmem", evmHop, evmReference, memoryFetch, { ...memory, unit: "us", detail: "same race, in-memory fetch" }),
];
const evmQuotes = captured;
rows.push(await raceRow("quote-sol-inmem", solHop, solReference, memoryFetch, { ...memory, unit: "us", detail: "same race, in-memory fetch" }));

const pool = (quoteAddress, quoteSymbol) => ({ poolAddress: "0xd0b53d9277642d899df5c87a3966a349a798f224", dex: "uniswap", chainKey: "base", baseSymbol: "WETH", baseAddress: TOKENS.baseWeth.address, quoteSymbol, quoteAddress, liquidityUsd: 50_000_000, priceUsd: 3000, baseDecimals: 18 });
const usdcPool = pool(TOKENS.baseUsdc.address, "USDC");
const planInput = {
  tokenSymbol: "WETH",
  tokenAddress: TOKENS.baseWeth.address,
  pairMap: { pools: [usdcPool], top: usdcPool },
  holdings: [
    { symbol: "USDC", address: TOKENS.baseUsdc.address, amount: 100, usd: 100, native: false, decimals: 6, chainKey: "base" },
    { symbol: "ETH", address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE", amount: 1, usd: 3000, native: true, decimals: 18, chainKey: "base" },
  ],
  minNativeReserve: 0.001,
  notionalUsd: 5,
  quoteAssets: config.quoteAssets,
  chainKey: "base",
};
const priced = evmQuotes.filter((quote) => quote.priceImpactPct !== null).map((quote, index) => ({ planId: `agg:${index}`, kind: "aggregator", hops: ["USDC->WETH"], ...quote, chainKey: "base", feeRank: 1 }));
const micro = { warmup: 200, n: runs ?? 500, batch: 100 };
const checkedMicro = (name, fn, check, detail) => {
  const failure = check(fn());
  return row(name, "us", measureSync(fn, micro), { work: failure ? `FAIL ${failure}` : "ok", detail: `${detail}, ${micro.batch} ops per sample`, warmup: micro.warmup });
};
rows.push(
  checkedMicro("choose-quote", () => chooseQuote(evmQuotes), (quote) => (quote.provider ? null : "no winner"), `chooseQuote over ${evmQuotes.length} race quotes`),
  checkedMicro("choose-signable", () => chooseSignableQuote(evmQuotes), (quote) => (quote.signable ? null : "winner not signable"), `chooseSignableQuote over ${evmQuotes.length} quotes`),
  checkedMicro("plan-routes", () => planRoutes(planInput), (plans) => (plans.length === 3 ? null : `${plans.length} plans, want 3`), "planRoutes, USDC+ETH holdings, 3 plans"),
  checkedMicro("pick-route", () => pickRoute(priced, 50, 20), (route) => (route.kind === "aggregator" ? null : route.reason), `pickRoute over ${priced.length} priced routes`),
);

const counts = await mockCounts(mock);
const evmCalls = loop.warmup + loop.n;
const wantCounts = { "0x quote": evmCalls, "1inch quote": evmCalls, "kyber base routes": evmCalls, "velora prices": evmCalls, "lifi quote": evmCalls, "jupiter quote": evmCalls };
const short = Object.entries(wantCounts).filter(([key, want]) => countOf(counts, key) !== want);
if (short.length > 0) rows[0].work = `FAIL mock counts ${short.map(([key, want]) => `${key}=${countOf(counts, key)} want ${want}`).join(", ")}`;
if (globalThis.__benchBlocked) rows[0].work = `FAIL ${globalThis.__benchBlocked} non-loopback connects`;
emit({ rows, counts });
