import assert from "node:assert/strict";
import test from "node:test";
import { assertLiveEdges, loadConfig } from "../src/config.js";
import { assertHyperliquidSigning } from "../src/signing-policy/hypercore.js";
import { spendJournal } from "../src/spend.js";

const order = { type: "order", orders: [{ a: 1, b: true, p: "1750", s: "0.006", r: false, t: { limit: { tif: "Ioc" } } }], grouping: "na" };

test("MAX_USD_PER_TRADE and DAILY_USD_CAP have no default and take only a positive number", () => {
  const config = loadConfig({});
  assert.deepEqual([config.maxUsdPerTrade, config.dailyUsdCap], [null, null]);
  assert.deepEqual([loadConfig({ MAX_USD_PER_TRADE: "12.5", DAILY_USD_CAP: "40" }).maxUsdPerTrade, loadConfig({ DAILY_USD_CAP: "40" }).dailyUsdCap], [12.5, 40]);
  for (const raw of ["0", "-1", "abc", "Infinity"]) {
    assert.throws(() => loadConfig({ MAX_USD_PER_TRADE: raw }), /^Error: MAX_USD_PER_TRADE must be a positive number of USD$/, raw);
    assert.throws(() => loadConfig({ DAILY_USD_CAP: raw }), /^Error: DAILY_USD_CAP must be a positive number of USD$/, raw);
  }
});

test("live boot refuses while either cap is unset", () => {
  const live = { WHALE_BROADCAST: "true" };
  assert.throws(() => assertLiveEdges(loadConfig(live), live), /^Error: MAX_USD_PER_TRADE is not set, so live sends are refused$/);
  const daily = { ...live, MAX_USD_PER_TRADE: "5" };
  assert.throws(() => assertLiveEdges(loadConfig(daily), daily), /^Error: DAILY_USD_CAP is not set, so live sends are refused$/);
});

test("with no daily cap the spend journal reserves nothing", async () => {
  assert.equal(await spendJournal(null, null, () => "2026-12-03").reserve("k", 1), "cap");
});

test("the HyperCore signing policy refuses an order while MAX_USD_PER_TRADE is unset", () => {
  assert.throws(() => assertHyperliquidSigning(order, { maxLeverage: 3, maxOrderUsd: null, sellLimits: {} }), /MAX_USD_PER_TRADE is not set/);
  assert.doesNotThrow(() => assertHyperliquidSigning(order, { maxLeverage: 3, maxOrderUsd: 20, sellLimits: {} }));
});
