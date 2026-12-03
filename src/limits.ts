import type { ChainRef } from "./domain.js";
import { chainByEvmId, chainByKey, type QuoteAssets } from "./chains.js";

export type LimitConfig = {
  maxUsdPerTrade: number | null;
  dailyUsdCap: number | null;
  maxSlippageBps: number;
  slippageHardMaxBps: number;
  maxLeverage: number | null;
  minLiquidityUsd: number;
  killSwitch: boolean;
  enabledChainKeys: ReadonlySet<string>;
  minExecutionSlippageBps?: number;
  quoteAssets?: QuoteAssets;
  spendTimezone?: string;
};

export type Liquidity = { source: "caller" | "whale"; usd: number | null };

export type LimitInput = {
  notionalUsd: number;
  slippageBps: number;
  leverage: number;
  spentTodayUsd: number;
  chain: ChainRef;
  chainKey: string;
  liquidity: Liquidity;
};

export type LimitDecision = { ok: true } | { ok: false; reason: string };

export const HYPERLIQUID_MIN_ORDER_USD = 10;

export type LiveCaps = { maxUsdPerTrade: number; dailyUsdCap: number };

export function liveCaps(config: Pick<LimitConfig, "maxUsdPerTrade" | "dailyUsdCap">): LiveCaps | string {
  const { maxUsdPerTrade, dailyUsdCap } = config;
  if (maxUsdPerTrade === null) return "MAX_USD_PER_TRADE is not set, so live sends are refused";
  if (dailyUsdCap === null) return "DAILY_USD_CAP is not set, so live sends are refused";
  return { maxUsdPerTrade, dailyUsdCap };
}

export const BRIDGE_FEE_UNSET = "MAX_BRIDGE_FEE_BPS is not set, so live bridges are refused";

export type BridgeCapConfig = Pick<LimitConfig, "maxUsdPerTrade" | "dailyUsdCap"> & { maxBridgeUsd: number | null; dailyBridgeUsdCap: number | null; maxBridgeFeeBps: number | null };

export type LiveBridgeCaps = LiveCaps & { maxBridgeUsd: number; dailyBridgeUsdCap: number; maxBridgeFeeBps: number };

export function liveBridgeCaps(config: BridgeCapConfig): LiveBridgeCaps | string {
  const caps = liveCaps(config);
  if (typeof caps === "string") return caps;
  const { maxBridgeUsd, dailyBridgeUsdCap, maxBridgeFeeBps } = config;
  if (maxBridgeUsd === null) return "MAX_BRIDGE_USD is not set, so live bridges are refused";
  if (dailyBridgeUsdCap === null) return "DAILY_BRIDGE_USD_CAP is not set, so live bridges are refused";
  if (maxBridgeFeeBps === null) return BRIDGE_FEE_UNSET;
  return { ...caps, maxBridgeUsd, dailyBridgeUsdCap, maxBridgeFeeBps };
}

export const PERP_LEVERAGE_UNSET = "MAX_PERP_LEVERAGE is not set, so live perp orders are refused";

export function belowPerpMinimum(config: Pick<LimitConfig, "maxUsdPerTrade">, notionalUsd: number): string | null {
  const minimum = `hyperliquid perp orders need at least ${HYPERLIQUID_MIN_ORDER_USD} USD notional`;
  if (config.maxUsdPerTrade !== null && config.maxUsdPerTrade < HYPERLIQUID_MIN_ORDER_USD) return `${minimum}, and MAX_USD_PER_TRADE is ${config.maxUsdPerTrade}`;
  return notionalUsd >= HYPERLIQUID_MIN_ORDER_USD ? null : minimum;
}

export function checkLimits(config: LimitConfig, input: LimitInput): LimitDecision {
  if (config.killSwitch) return { ok: false, reason: "kill switch is on" };
  if (!config.enabledChainKeys.has(input.chainKey)) {
    return { ok: false, reason: `chain ${input.chainKey} is disabled` };
  }
  if (!(input.notionalUsd > 0)) return { ok: false, reason: "notional is not positive" };
  if (config.maxUsdPerTrade !== null && input.notionalUsd > config.maxUsdPerTrade) {
    return { ok: false, reason: `notional exceeds ${config.maxUsdPerTrade} USD` };
  }
  if (config.dailyUsdCap !== null && input.spentTodayUsd + input.notionalUsd > config.dailyUsdCap) {
    return { ok: false, reason: `daily cap ${config.dailyUsdCap} USD` };
  }
  if (input.slippageBps < 0 || input.slippageBps > config.maxSlippageBps) {
    return { ok: false, reason: `slippage exceeds ${config.maxSlippageBps} bps` };
  }
  if (input.slippageBps > config.slippageHardMaxBps) {
    return { ok: false, reason: `slippage exceeds hard max ${config.slippageHardMaxBps} bps` };
  }
  if (input.leverage > 1 && !(input.chain.kind === "hypercore" && input.chain.market === "perp")) {
    return { ok: false, reason: "leverage above 1 applies only to a HyperCore perp" };
  }
  if (input.chain.kind === "hypercore" && config.maxLeverage !== null && input.leverage > config.maxLeverage) {
    return { ok: false, reason: `leverage exceeds ${config.maxLeverage}` };
  }
  if (input.chain.kind !== "hypercore") {
    const { source, usd } = input.liquidity;
    if (usd === null && source === "whale") return { ok: false, reason: "liquidity unknown" };
    if (usd !== null && usd < config.minLiquidityUsd) return { ok: false, reason: `liquidity below ${config.minLiquidityUsd} USD` };
  }
  return { ok: true };
}

export function chainKeyFor(chain: ChainRef): string | undefined {
  if (chain.kind === "solana") return "solana";
  if (chain.kind === "hypercore") return "hypercore";
  return chainByEvmId(chain.chainId)?.key;
}

export function knownChain(chainKey: string): boolean {
  return chainByKey(chainKey) !== undefined;
}
