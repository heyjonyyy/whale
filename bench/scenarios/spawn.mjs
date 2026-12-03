// Process-start scenarios: node-floor, cli-cold, cli-cold-balance, mcp-cold.
// Each sample spawns a fresh node process. One warmup spawn per row is discarded so the OS file cache is warm.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { EVM_QUOTE, TAKER_EVM, assetArg, mockOut } from "../lib/market.mjs";
import { GUARD, NODE, PROFILE, childEnv, context, countOf, emit, mockCounts, nowMs, row, vendorEnv } from "../lib/common.mjs";

const { root, mock, runs } = context();
const scenario = process.argv[2];
const n = runs ?? 15;
const THINK_MS = Number(process.env.BENCH_MCP_THINK_MS ?? "0");
const guard = [...PROFILE, "--import", pathToFileURL(GUARD).href];
const env = childEnv(await vendorEnv(root, mock));
const expectedOut = mockOut("zeroex", EVM_QUOTE.sell.address, EVM_QUOTE.buy.address, EVM_QUOTE.sellAmount);

function timed(args, childEnvironment) {
  return new Promise((resolve) => {
    const start = nowMs();
    const child = spawn(NODE, args, { cwd: root, env: childEnvironment, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolve({ ms: nowMs() - start, code, stdout, stderr }));
  });
}

async function sampled(name, args, check, detail) {
  const samples = [];
  let errors = 0;
  let firstFailure = null;
  for (let i = 0; i <= n; i += 1) {
    const result = await timed(args, env);
    const failure = result.code !== 0 ? `exit ${result.code}: ${result.stderr.trim().slice(0, 200)}` : result.stderr.includes("BENCH-NET-BLOCKED") ? "non-loopback connect" : check(result.stdout);
    if (i === 0) continue;
    samples.push(result.ms);
    if (failure) {
      errors += 1;
      firstFailure ??= failure;
    }
  }
  return row(name, "ms", samples, { errors, work: firstFailure ? `FAIL ${firstFailure}` : "ok", detail, warmup: 1 });
}

function quoteCheck(stdout) {
  const result = JSON.parse(stdout.trim().split("\n").pop() ?? "{}");
  if (result.status !== "quoted") return `status ${result.status} ${result.reason ?? ""}`;
  if (result.quote.provider !== "zeroex" || result.quote.buyAmount !== expectedOut) return `quote ${result.quote.provider} ${result.quote.buyAmount}, want zeroex ${expectedOut}`;
  return null;
}

const quoteArgs = [
  "quote",
  ...["--sell-chain", "base", "--sell-address", EVM_QUOTE.sell.address, "--sell-symbol", "USDC", "--sell-decimals", "6"],
  ...["--buy-chain", "base", "--buy-address", EVM_QUOTE.buy.address, "--buy-symbol", "WETH", "--buy-decimals", "18"],
  ...["--sell-amount", EVM_QUOTE.sellAmount, "--slippage-bps", "50", "--taker", TAKER_EVM],
];

async function mcpSession() {
  const child = spawn(NODE, [...guard, join(root, "dist/src/mcp-server.js")], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
  });
  const call = (id, method, params) =>
    new Promise((resolve) => {
      const start = nowMs();
      waiting.set(id, (message) => resolve({ message, ms: nowMs() - start }));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const spawned = nowMs();
  await call(1, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "bench", version: "0" } });
  const initMs = nowMs() - spawned;
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const tools = await call(2, "tools/list", {});
  const toolsMs = nowMs() - spawned;
  if (THINK_MS > 0) await new Promise((resolve) => setTimeout(resolve, THINK_MS));
  const quotes = [];
  for (let k = 0; k < 6; k += 1) {
    const args = { sell: assetArg(EVM_QUOTE.sell), buy: assetArg(EVM_QUOTE.buy), sellAmount: EVM_QUOTE.sellAmount, slippageBps: 50, taker: null };
    quotes.push(await call(3 + k, "tools/call", { name: "quote", arguments: args }));
  }
  child.stdin.end();
  const code = await new Promise((resolve) => child.on("close", resolve));
  const names = tools.message.result?.tools?.map((tool) => tool.name) ?? [];
  const failures = [];
  if (code !== 0) failures.push(`exit ${code}`);
  if (stderr.includes("BENCH-NET-BLOCKED")) failures.push("non-loopback connect");
  if (!names.includes("quote")) failures.push(`tools/list has ${names.length} tools and no quote`);
  const quoteFailures = quotes.map(({ message }) => (message.result?.isError ? message.result.content[0].text : quoteCheck(message.result?.content?.[0]?.text ?? "{}")));
  return { initMs, toolsMs, quoteMs: quotes.map((quote) => quote.ms), failures, quoteFailures, tools: names.length };
}

async function mcpRows() {
  const sessions = [];
  for (let i = 0; i <= n; i += 1) sessions.push(await mcpSession());
  const kept = sessions.slice(1);
  const failed = kept.filter((session) => session.failures.length > 0);
  const startWork = failed.length > 0 ? `FAIL ${failed[0].failures[0]}` : "ok";
  const first = kept.map((session) => session.quoteFailures[0]).filter(Boolean);
  const warm = kept.flatMap((session) => session.quoteFailures.slice(1)).filter(Boolean);
  return [
    row("mcp-cold-init", "ms", kept.map((session) => session.initMs), { errors: failed.length, work: startWork, detail: "spawn to initialize reply", warmup: 1 }),
    row("mcp-cold-tools", "ms", kept.map((session) => session.toolsMs), { errors: failed.length, work: startWork, detail: `spawn to tools/list reply (${kept[0]?.tools} tools)`, warmup: 1 }),
    row("mcp-quote-first", "ms", kept.map((session) => session.quoteMs[0]), { errors: first.length, work: first[0] ? `FAIL ${first[0]}` : "ok", detail: `first quote tools/call in the process, ${THINK_MS} ms after the tools/list reply`, warmup: 1 }),
    row("mcp-quote-warm", "ms", kept.flatMap((session) => session.quoteMs.slice(1)), { errors: warm.length, work: warm[0] ? `FAIL ${warm[0]}` : "ok", detail: "quote calls 2 to 6 in the same process", warmup: 1 }),
  ];
}

const rows = [];
if (scenario === "node-floor") {
  rows.push(await sampled("node-floor", [...guard, "-e", ""], () => null, "spawn node with the net guard and an empty script"));
} else if (scenario === "cli-cold") {
  rows.push(await sampled("cli-cold", [...guard, join(root, "dist/src/cli.js"), ...quoteArgs], quoteCheck, "cli.js quote base USDC->WETH with a taker: 0x, 1inch, kyber, lifi calls"));
} else if (scenario === "cli-cold-balance") {
  const balanceCheck = (stdout) => {
    const result = JSON.parse(stdout.trim().split("\n").pop() ?? "{}");
    return result.holdings?.[0]?.amount === 1 ? null : `holdings ${JSON.stringify(result).slice(0, 160)}`;
  };
  rows.push(await sampled("cli-cold-balance", [...guard, join(root, "dist/src/cli.js"), "balance", "--chain", "base", "--address", TAKER_EVM], balanceCheck, "cli.js balance base, eth_chainId + eth_getBalance"));
} else if (scenario === "mcp-cold") {
  rows.push(...(await mcpRows()));
} else {
  throw new Error(`unknown spawn scenario ${scenario}`);
}

// Every spawn, warmup included, must have reached the mock: 4 vendor calls per CLI quote (velora skips with no price
// reference), 3 per MCP quote (no taker, so LI.FI skips too), 6 MCP quotes per session.
const counts = await mockCounts(mock);
const vendorCalls = countOf(counts, "0x") + countOf(counts, "kyber") + countOf(counts, "1inch") + countOf(counts, "lifi");
const wantCalls = { "cli-cold": (n + 1) * 4, "mcp-cold": (n + 1) * 6 * 3 }[scenario];
if (wantCalls !== undefined && vendorCalls !== wantCalls) {
  for (const item of rows) if (item.name.includes("quote") || item.name === "cli-cold") item.work = `FAIL mock saw ${vendorCalls} vendor calls, want ${wantCalls}`;
}
emit({ rows, counts });
