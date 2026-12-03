import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const GUARD = join(dirname(fileURLToPath(import.meta.url)), "net-guard.mjs");
export const NODE = process.execPath;
// run.mjs --cpu-prof-dir sets this, and every node process a scenario spawns writes a .cpuprofile there.
export const PROFILE = process.env.BENCH_CPU_PROF_DIR ? ["--cpu-prof", "--cpu-prof-dir", process.env.BENCH_CPU_PROF_DIR] : [];

// Scenario scripts get BENCH_ROOT, BENCH_MOCK, and BENCH_RUNS from bench/run.mjs.
export function context() {
  const root = process.env.BENCH_ROOT;
  const mock = process.env.BENCH_MOCK;
  if (!root || !mock) throw new Error("run scenarios through bench/run.mjs");
  const runs = Number(process.env.BENCH_RUNS ?? "");
  return { root, mock, runs: Number.isInteger(runs) && runs > 0 ? runs : null };
}

export function dist(root, path) {
  return import(pathToFileURL(join(root, "dist", path)).href);
}

// Import a dependency the way the checkout's dist code resolves it (ESM "import" condition), so both share one instance.
export function rootImport(root, specifier) {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const subpath = specifier === name ? "." : `.${specifier.slice(name.length)}`;
  const dir = join(root, "node_modules", name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const pick = (entry) => (typeof entry === "string" ? entry : entry && (pick(entry.import) ?? pick(entry.default)));
  const entry = pkg.exports ? pick(pkg.exports[subpath]) : subpath === "." ? (pkg.main ?? "index.js") : subpath;
  if (!entry) throw new Error(`cannot resolve ${specifier} in ${root}`);
  return import(pathToFileURL(join(dir, entry)).href);
}

// A child env built from scratch: PATH and HOME from the scenario (HOME is a scratch dir), plus what the caller adds.
export function childEnv(extra = {}) {
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/nonexistent", ...extra };
  for (const name of ["WHALE_BROADCAST", "OKX_API_KEY", "OKX_API_SECRET", "OKX_API_PASSPHRASE", "TURNKEY_API_PRIVATE_KEY", "DATABASE_URL"]) {
    if (name in env) throw new Error(`${name} must stay unset in a bench child env`);
  }
  return env;
}

// Every vendor base and RPC whale can reach points at the mock. RPC env names come from the checkout's chain table,
// so a new chain with a default public RPC cannot slip past.
export async function vendorEnv(root, mock) {
  const { CHAINS } = await dist(root, "src/chains.js");
  const env = {
    ZEROX_API_BASE: `${mock}/0x`,
    ZEROX_API_KEY: "bench",
    JUPITER_API_BASE: `${mock}/jup/swap/v1`,
    JUPITER_API_KEY: "bench",
    LIFI_API_BASE: `${mock}/lifi/v1`,
    LIFI_API_KEY: "bench",
    KYBER_API_BASE: `${mock}/kyber`,
    VELORA_API_BASE: `${mock}/velora`,
    ONEINCH_API_BASE: `${mock}/1inch`,
    ONEINCH_API_KEY: "bench",
    COINGECKO_API_BASE: `${mock}/coingecko/api/v3`,
    DEXSCREENER_API_BASE: `${mock}/dexscreener`,
    // The default is 30 calls per provider per minute. A benchmark makes thousands, and a tripped budget returns an empty quote fast.
    PROVIDER_BUDGET_PER_MINUTE: "100000000",
  };
  for (const chain of CHAINS) {
    if (chain.chain.kind === "evm") env[chain.rpcEnv] = `${mock}/rpc/${chain.chain.chainId}`;
    else if (chain.chain.kind === "solana") env[chain.rpcEnv] = `${mock}/rpc/solana`;
    else env[chain.rpcEnv] = `${mock}/hl`;
  }
  return env;
}

export async function mockCounts(mock) {
  const response = await fetch(`${mock}/__bench/counts`);
  return response.json();
}

export function countOf(counts, prefix) {
  return Object.entries(counts).reduce((sum, [key, value]) => (key.startsWith(prefix) ? sum + value : sum), 0);
}

export function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

// Results go to a module-level sink so the JIT cannot drop a call whose result nobody reads.
export let sink;

// Per-op microseconds. batch > 1 times a run of ops and divides, for ops near the timer's resolution.
export function measureSync(fn, { warmup, n, batch = 1 }) {
  for (let i = 0; i < warmup * batch; i += 1) sink = fn(i);
  const samples = [];
  for (let i = 0; i < n; i += 1) {
    const start = process.hrtime.bigint();
    for (let b = 0; b < batch; b += 1) sink = fn(b);
    samples.push(Number(process.hrtime.bigint() - start) / 1e3 / batch);
  }
  return samples;
}

export async function measureAsync(fn, { warmup, n }) {
  for (let i = 0; i < warmup; i += 1) sink = await fn(i);
  const samples = [];
  for (let i = 0; i < n; i += 1) {
    const start = process.hrtime.bigint();
    sink = await fn(warmup + i);
    samples.push(Number(process.hrtime.bigint() - start) / 1e3);
  }
  return samples;
}

export function row(name, unit, samples, { errors = 0, work, detail, warmup, extra } = {}) {
  return { name, unit, samples, errors, work: work ?? "ok", ...(detail ? { detail } : {}), ...(warmup !== undefined ? { warmup } : {}), ...(extra ? { extra } : {}) };
}

export function emit(result) {
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
