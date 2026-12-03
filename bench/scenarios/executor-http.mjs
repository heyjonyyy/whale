// executor-http: spawn node dist/src/executor-server.js in dry-run against the mock, then drive it over HTTP keep-alive.
// The server rate-limits by source IP (60 requests a minute globally, 10 a minute on /execute). The client rotates
// loopback source addresses (127.0.x.y) so it measures the handlers, not 429s; each rotation opens a new connection.
import "../lib/net-guard.mjs";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { TOKENS, mockOut } from "../lib/market.mjs";
import { GUARD, NODE, PROFILE, childEnv, context, countOf, emit, mockCounts, nowMs, row, vendorEnv } from "../lib/common.mjs";

const { root, mock, runs } = context();
const TOKEN = "bench-executor-token-0123456789";
const PER_IP = { get: 55, execute: 9 };
const notes = [];

function listenable(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(null));
    probe.listen(port, "127.0.0.1", () => {
      const chosen = probe.address().port;
      probe.close(() => resolve(chosen));
    });
  });
}

let port = await listenable(8788);
if (port === null) {
  port = await listenable(0);
  notes.push(`127.0.0.1:8788 was busy, so the executor listened on ephemeral port ${port}`);
}

const env = childEnv({ ...(await vendorEnv(root, mock)), EXECUTOR_AUTH_TOKEN: TOKEN, HOST: "127.0.0.1", PORT: String(port) });
const spawnedAt = nowMs();
const server = spawn(NODE, [...PROFILE, "--import", pathToFileURL(GUARD).href, join(root, "dist/src/executor-server.js")], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
let serverStderr = "";
let logBytes = 0;
server.stderr.on("data", (chunk) => (serverStderr += chunk));
const bootMs = await new Promise((resolve, reject) => {
  server.once("exit", (code) => reject(new Error(`executor exited ${code}: ${serverStderr.slice(0, 300)}`)));
  createInterface({ input: server.stdout }).on("line", (line) => {
    logBytes += line.length + 1;
    if (line.includes('"service":"executor"') && line.includes(`"port":${port}`)) resolve(nowMs() - spawnedAt);
  });
});

function* addresses() {
  for (let a = 1; a < 255; a += 1) for (let b = 1; b < 255; b += 1) yield `127.0.${a}.${b}`;
}
const pool = addresses();
function lane() {
  return { ip: pool.next().value, agent: new http.Agent({ keepAlive: true, maxSockets: 1 }), get: PER_IP.get, execute: PER_IP.execute };
}

let keySeq = 0;
function intent() {
  const top = { poolAddress: "0xd0b53d9277642d899df5c87a3966a349a798f224", dex: "uniswap", chainKey: "base", baseSymbol: "WETH", baseAddress: TOKENS.baseWeth.address, quoteSymbol: "USDC", quoteAddress: TOKENS.baseUsdc.address, liquidityUsd: 50_000_000, priceUsd: 3000, baseDecimals: 18 };
  return {
    idempotencyKey: `bench-${process.pid}-${(keySeq += 1)}`,
    side: "buy",
    notionalUsd: 5,
    slippageBps: 50,
    token: { symbol: "WETH", address: TOKENS.baseWeth.address, decimals: 18, chain: TOKENS.baseWeth.chain, chainKey: "base", pairMap: { pools: [top], top } },
    holdings: [{ symbol: "USDC", address: TOKENS.baseUsdc.address, amount: 100, usd: 100, native: false, decimals: 6, chainKey: "base" }],
    hyperliquid: null,
    receivedAtMs: Date.now(),
  };
}

const KINDS = {
  health: { budget: "get", method: "GET", path: "/health", check: (body) => (body.ok === true ? null : "health not ok") },
  status: { budget: "get", method: "GET", path: "/status", auth: true, check: (body) => (body.ok === true && body.service === "executor" && body.live === false ? null : `status ${JSON.stringify(body).slice(0, 80)}`) },
  execute: { budget: "execute", method: "POST", path: "/execute", auth: true, body: intent, check: checkReport },
};

function checkReport(report) {
  if (report.mode !== "dry_run" || report.decision !== "would_send") return `report ${report.decision} ${report.reason}`;
  const route = report.route;
  if (!["zeroex", "kyberswap"].includes(route?.provider)) return `route provider ${route?.provider}`;
  const want = mockOut(route.provider, TOKENS.baseUsdc.address, TOKENS.baseWeth.address, "5000000");
  return route.buyAmount === want ? null : `buyAmount ${route.buyAmount}, want ${want}`;
}

const tally = { statuses: {}, failures: 0, reason: null, winners: new Set() };
function send(state, kind) {
  const spec = KINDS[kind];
  if (state.lane[spec.budget] === 0) state.lane = lane();
  state.lane[spec.budget] -= 1;
  const payload = spec.body ? JSON.stringify(spec.body()) : undefined;
  const headers = { ...(spec.auth ? { authorization: `Bearer ${TOKEN}` } : {}), ...(payload ? { "content-type": "application/json" } : {}) };
  return new Promise((resolve, reject) => {
    const start = nowMs();
    const request = http.request({ host: "127.0.0.1", port, method: spec.method, path: spec.path, agent: state.lane.agent, localAddress: state.lane.ip, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const ms = nowMs() - start;
        tally.statuses[response.statusCode] = (tally.statuses[response.statusCode] ?? 0) + 1;
        let failure = response.statusCode === 200 ? null : `HTTP ${response.statusCode}`;
        if (!failure) {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          failure = spec.check(body);
          if (kind === "execute") tally.winners.add(body.route?.provider);
        }
        if (failure) {
          tally.failures += 1;
          tally.reason ??= `${kind}: ${failure}`;
        }
        resolve({ ms, failed: failure !== null });
      });
    });
    request.on("error", reject);
    request.end(payload);
  });
}

function serverCpuMs() {
  const fields = readFileSync(`/proc/${server.pid}/stat`, "utf8").split(") ")[1].split(" ");
  return ((Number(fields[11]) + Number(fields[12])) * 1000) / 100;
}

const mockCpuMs = async () => (await (await fetch(`${mock}/__bench/cpu`)).json()).cpuMs;

async function phase(kind, total, concurrency) {
  const before = { failures: tally.failures, server: serverCpuMs(), client: process.cpuUsage(), mock: await mockCpuMs() };
  const samples = [];
  let next = 0;
  const start = nowMs();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      const state = { lane: lane() };
      while (next < total) {
        next += 1;
        samples.push((await send(state, kind)).ms);
      }
    }),
  );
  const wallMs = nowMs() - start;
  const client = process.cpuUsage(before.client);
  const share = (ms) => ms / wallMs;
  return { samples, errors: tally.failures - before.failures, rps: (total / wallMs) * 1000, serverCpu: share(serverCpuMs() - before.server), clientCpu: share((client.user + client.system) / 1000), mockCpu: share((await mockCpuMs()) - before.mock) };
}

const WARMUP = 20;
for (const kind of Object.keys(KINDS)) await phase(kind, WARMUP, 1);
const n = runs ?? 300;
const rows = [row("executor-boot", "ms", [bootMs], { detail: "spawn to listening, one sample", warmup: 0 })];
const pct = (x) => `${Math.round(x * 100)}%`;
for (const [kind, concurrency, total] of [["health", 1, n], ["status", 1, n], ["execute", 1, n], ["health", 8, n * 4], ["execute", 8, n * 2]]) {
  const result = await phase(kind, total, concurrency);
  const detail = concurrency === 1 ? `${KINDS[kind].method} ${KINDS[kind].path}, one at a time over keep-alive` : `${Math.round(result.rps)} req/s at concurrency 8, cpu server ${pct(result.serverCpu)} client ${pct(result.clientCpu)} mock ${pct(result.mockCpu)}`;
  const work = result.errors > 0 ? `FAIL ${tally.reason}` : "ok";
  rows.push(row(`http-${kind}-${concurrency === 1 ? "seq" : "c8"}`, "ms", result.samples, { errors: result.errors, work, detail, warmup: WARMUP, extra: { rps: result.rps, serverCpu: result.serverCpu, clientCpu: result.clientCpu, mockCpu: result.mockCpu } }));
}

server.kill("SIGTERM");
await new Promise((resolve) => server.once("close", resolve));
const counts = await mockCounts(mock);
const executes = WARMUP + n + n * 2;
const vendorShort = ["0x price", "1inch quote", "kyber base routes", "velora prices"].filter((key) => countOf(counts, key) !== executes);
let work = tally.reason ? `FAIL ${tally.reason}` : "ok";
if (vendorShort.length > 0) work = `FAIL mock counts ${vendorShort.map((key) => `${key}=${countOf(counts, key)}`).join(", ")}, want ${executes} each`;
if (serverStderr.includes("BENCH-NET-BLOCKED")) work = "FAIL non-loopback connect from the executor";
for (const item of rows) if (item.name.includes("execute") && item.work === "ok") item.work = work;
notes.push(`HTTP statuses ${JSON.stringify(tally.statuses)}; winners ${[...tally.winners].join(",")}; executor wrote ${logBytes} bytes of stdout logs`);
emit({ rows, counts, notes });
