// Dry-run benchmark for whale. See bench/README.md.
// node bench/run.mjs [--root <checkout>] [--runs N] [--only <scenario,...>] [--json out.json] [--mock-delay-ms N] [--mcp-think-ms N]
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const BENCH = dirname(fileURLToPath(import.meta.url));
const SCENARIOS = {
  "node-floor": "spawn.mjs",
  "cli-cold": "spawn.mjs",
  "cli-cold-balance": "spawn.mjs",
  "mcp-cold": "spawn.mjs",
  "quote-fanout": "quote.mjs",
  "tx-build": "txbuild.mjs",
  signing: "signing.mjs",
  "executor-http": "executor-http.mjs",
};

function parseArgs(argv) {
  const out = { root: dirname(BENCH), runs: null, only: Object.keys(SCENARIOS), json: null, delayMs: 0, profDir: null, thinkMs: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (argv[i] === "--root") out.root = resolve(value);
    else if (argv[i] === "--runs") out.runs = Number(value);
    else if (argv[i] === "--only") out.only = value.split(",").map((item) => item.trim()).filter(Boolean);
    else if (argv[i] === "--json") out.json = resolve(value);
    else if (argv[i] === "--mock-delay-ms") out.delayMs = Number(value);
    else if (argv[i] === "--cpu-prof-dir") out.profDir = resolve(value);
    else if (argv[i] === "--mcp-think-ms") out.thinkMs = Number(value);
    else throw new Error(`unknown argument ${argv[i]}. usage: node bench/run.mjs [--root <checkout>] [--runs N] [--only <scenario,...>] [--json out.json] [--mock-delay-ms N] [--cpu-prof-dir DIR] [--mcp-think-ms N]`);
    i += 1;
  }
  for (const name of out.only) if (!SCENARIOS[name]) throw new Error(`unknown scenario ${name}. known: ${Object.keys(SCENARIOS).join(", ")}`);
  if (out.runs !== null && !(Number.isInteger(out.runs) && out.runs > 0)) throw new Error("--runs must be a positive integer");
  if (!existsSync(join(out.root, "dist/src/cli.js"))) throw new Error(`${out.root} has no dist/src/cli.js. Run pnpm run build there first.`);
  return out;
}

export function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
  const mid = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { n: sorted.length, median, p95: at(0.95), min: sorted[0], max: sorted[sorted.length - 1] };
}

function startMock(delayMs, baseEnv) {
  const child = spawn(process.execPath, [join(BENCH, "mock-vendors.mjs"), "--delay-ms", String(delayMs)], { env: baseEnv, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((done, fail) => {
    child.once("exit", (code) => fail(new Error(`mock exited ${code}`)));
    createInterface({ input: child.stdout }).once("line", (line) => done({ child, url: JSON.parse(line).url }));
  });
}

function runScenario(name, env, profDir) {
  const profile = profDir ? ["--cpu-prof", "--cpu-prof-dir", join(profDir, name)] : [];
  const childEnv = profDir ? { ...env, BENCH_CPU_PROF_DIR: join(profDir, name) } : env;
  return new Promise((done) => {
    const child = spawn(process.execPath, [...profile, join(BENCH, "scenarios", SCENARIOS[name]), name], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => {
      const last = stdout.trim().split("\n").pop();
      try {
        if (code !== 0) throw new Error(`exit ${code}`);
        done(JSON.parse(last));
      } catch (error) {
        done({ rows: [{ name, unit: "ms", samples: [], errors: 1, work: `FAIL scenario crashed (${error.message}): ${stderr.trim().split("\n").slice(-3).join(" | ")}` }] });
      }
    });
  });
}

function machine(root) {
  const git = (...args) => {
    try {
      return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
    } catch {
      return "unknown";
    }
  };
  const dirty = git("status", "--porcelain", "--untracked-files=no", "--", "src") ? "+dirty-src" : "";
  return { node: process.version, nproc: os.availableParallelism(), cpu: os.cpus()[0]?.model ?? "unknown", loadavg: os.loadavg().map((x) => x.toFixed(2)), root, sha: `${git("rev-parse", "--short", "HEAD")}${dirty}`, branch: git("rev-parse", "--abbrev-ref", "HEAD") };
}

function fmt(value, unit) {
  if (value === undefined) return "-";
  return unit === "us" ? value.toFixed(1) : value.toFixed(value < 10 ? 2 : 1);
}

function printTable(results, info, finalLoad) {
  console.log(`node ${info.node}  nproc ${info.nproc}  cpu ${info.cpu}`);
  console.log(`root ${info.root} @ ${info.sha} (${info.branch})  loadavg start ${info.loadavg.join(" ")}  end ${finalLoad.join(" ")}`);
  const header = ["row", "warm", "n", "median", "p95", "min", "max", "unit", "err", "work", "detail"];
  const lines = results.map(({ row, s }) => [row.name, String(row.warmup ?? "-"), String(s.n), fmt(s.median, row.unit), fmt(s.p95, row.unit), fmt(s.min, row.unit), fmt(s.max, row.unit), row.unit, String(row.errors), row.work, row.detail ?? ""]);
  const widths = header.map((title, index) => Math.max(title.length, ...lines.map((line) => (index >= 9 ? 0 : line[index].length))));
  const show = (line) => line.map((cell, index) => (index >= 9 ? cell : index === 0 ? cell.padEnd(widths[index]) : cell.padStart(widths[index]))).join("  ");
  console.log(show(header));
  for (const line of lines) console.log(show(line));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const home = mkdtempSync(join(os.tmpdir(), "whale-bench-home-"));
  const baseEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home };
  const info = machine(args.root);
  const mock = await startMock(args.delayMs, baseEnv);
  const results = [];
  const scenarios = [];
  try {
    for (const name of args.only) {
      await fetch(`${mock.url}/__bench/reset`, { method: "POST" });
      const env = { ...baseEnv, BENCH_ROOT: args.root, BENCH_MOCK: mock.url, BENCH_MCP_THINK_MS: String(args.thinkMs), ...(args.runs ? { BENCH_RUNS: String(args.runs) } : {}) };
      const output = await runScenario(name, env, args.profDir);
      scenarios.push({ scenario: name, counts: output.counts ?? {}, notes: output.notes ?? [] });
      for (const row of output.rows) results.push({ scenario: name, row, s: row.samples.length ? stats(row.samples) : { n: 0 } });
    }
  } finally {
    mock.child.kill("SIGTERM");
    rmSync(home, { recursive: true, force: true });
  }
  const finalLoad = os.loadavg().map((x) => x.toFixed(2));
  printTable(results, info, finalLoad);
  for (const { scenario, notes } of scenarios) for (const note of notes) console.log(`note ${scenario}: ${note}`);
  if (args.json) {
    const rows = results.map(({ scenario, row, s }) => ({ scenario, ...row, ...s }));
    writeFileSync(args.json, `${JSON.stringify({ machine: { ...info, loadavgEnd: finalLoad }, mockDelayMs: args.delayMs, runs: args.runs, rows, scenarios }, null, 1)}\n`);
  }
  const failed = results.some(({ row }) => row.errors > 0 || row.work !== "ok");
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
