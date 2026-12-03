import { z } from "zod";
import { fetchBridgeQuotes, firmBridgeCall } from "./aggregators/bridge.js";
import { executeBridge, viemBridgeReads, type BridgeExecution, type BridgeOrder, type SignedBridgeTx } from "./bridge/execute.js";
import { bridgeSpend } from "./bridge/spend.js";
import { bridgeStatus } from "./bridge/status.js";
import { defaultIo, evmContext, rpcsFor } from "./broadcast/shared.js";
import type { AppConfig } from "./config.js";
import type { TxRecord } from "./domain.js";
import { liveBridgeCaps } from "./limits.js";
import type { TransactionSigner } from "./managed-signer.js";
import { bridgeRoute, chainAddresses, planRebalance, type BridgeQuote, type BridgeRoute } from "./rebalance.js";
import { bridgeRequestSchema } from "./schemas.js";
import { screenToken } from "./screening.js";
import type { SpendJournal } from "./spend.js";
import { sendBlock, type SupportTier } from "./support.js";
import type { SignerJobRecord } from "./whale-signer.js";

export const liveBridgeSchema = bridgeRequestSchema.extend({ idempotencyKey: z.string().min(1).max(200), mode: z.literal("live") });

export const bridgeNeedsSigner = { kind: "bridge", status: "skipped", reason: "a live bridge needs whale-signer. set WHALE_SIGNER_KEYSTORE and run whale-signer serve" } as const;

export type LiveBridge = { kind: "bridge" } & z.infer<typeof liveBridgeSchema>;

export type LiveBridgeResult = {
  kind: "bridge";
  status: "signed" | "sent" | "skipped";
  reason: string;
  provider: string | null;
  broadcast: boolean;
  jobs: SignerJobRecord[];
  txs: SignedBridgeTx[] | TxRecord[];
};

export type BridgeRunner = {
  quotes(route: BridgeRoute): Promise<BridgeQuote[]>;
  execute(order: BridgeOrder): Promise<BridgeExecution>;
};

export type LiveBridgeEnv = {
  config: AppConfig;
  owner: string;
  tierFor: ((chainKey: string) => SupportTier) | undefined;
  jobs: SignerJobRecord[];
  runner: BridgeRunner;
};

const EXECUTABLE = new Set(["lifi", "across"]);

export async function liveBridge(env: LiveBridgeEnv, command: LiveBridge): Promise<LiveBridgeResult> {
  const { config, jobs } = env;
  const skip = (reason: string): LiveBridgeResult => ({ kind: "bridge", status: "skipped", reason, provider: null, broadcast: false, jobs, txs: [] });
  const caps = liveBridgeCaps(config);
  if (typeof caps === "string") return skip(caps);
  for (const chainKey of [command.fromChainKey, command.destination.chainKey]) {
    const blocked = sendBlock("live", env.tierFor, chainKey, config.enabledChainKeys, false);
    if (blocked) return skip(blocked);
  }
  const allowlist = chainAddresses(config.enabledChainKeys, config.withdrawAllowlist);
  const policy = {
    enabledChainKeys: config.enabledChainKeys,
    allowlist,
    senders: chainAddresses(config.enabledChainKeys, [env.owner]),
    assets: config.quoteAssets,
    maxBridgeUsd: caps.maxBridgeUsd,
    maxFeeBps: caps.maxBridgeFeeBps,
    dailyBridgeCap: caps.dailyBridgeUsdCap,
  };
  const resolved = bridgeRoute(command, policy);
  if (resolved.kind === "refused") return skip(resolved.reason);
  const { route } = resolved;
  if (route.amountInUsd > caps.maxUsdPerTrade) return skip(`notional exceeds ${caps.maxUsdPerTrade} USD`);
  const quotes = (await env.runner.quotes(route)).filter((quote) => EXECUTABLE.has(quote.provider));
  const plan = planRebalance({ quotes, maxBridgeUsd: caps.maxBridgeUsd, maxFeeBps: caps.maxBridgeFeeBps, spentBridgeUsd: 0, dailyBridgeCap: caps.dailyBridgeUsdCap, ownAddresses: allowlist, allowlist });
  if (plan.kind === "skip") return skip(quotes.length === 0 ? "no LI.FI or Across route. Relay is quote-only" : plan.reason);
  const result = await env.runner.execute({ idempotencyKey: command.idempotencyKey, route, provider: plan.quote.provider });
  if (result.status === "skipped") return skip(result.reason);
  return { kind: "bridge", status: result.status, reason: result.reason, provider: result.provider, broadcast: result.status === "sent", jobs, txs: result.txs };
}

export type BridgeRunnerInput = {
  config: AppConfig;
  signer: TransactionSigner;
  journal: SpendJournal;
  secrets: readonly string[];
  recordTx: (key: string, tx: TxRecord) => Promise<void>;
};

export function bridgeRunner(input: BridgeRunnerInput): BridgeRunner {
  const { config } = input;
  return {
    quotes: (route) => fetchBridgeQuotes(config, route),
    async execute(order) {
      const caps = liveBridgeCaps(config);
      if (typeof caps === "string") return { status: "skipped", reason: caps };
      const chainKey = order.route.source.chainKey;
      const rpcs = rpcsFor(config, chainKey);
      if (rpcs.length === 0) return { status: "skipped", reason: `no RPC is configured for ${chainKey}` };
      const key = `bridge:${order.idempotencyKey}`;
      const evm = evmContext({ config, signer: input.signer, io: defaultIo(config), onTx: (tx) => input.recordTx(key, tx), fetchImpl: fetch, secrets: input.secrets }, chainKey, rpcs);
      return executeBridge(
        {
          evm,
          reads: viemBridgeReads(evm.chainId, rpcs),
          firm: (provider, route) => firmBridgeCall(config, provider, route),
          screen: (token) => screenToken(config, token),
          spend: bridgeSpend(input.journal, caps.dailyBridgeUsdCap),
          status: (lookup) => bridgeStatus(config, lookup),
          broadcast: config.live,
          trackTimeoutMs: 0,
        },
        order,
      );
    },
  };
}
