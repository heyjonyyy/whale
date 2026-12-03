// Sums self time in a V8 .cpuprofile by package (or by dist/src file) and prints the top entries.
// Usage: node bench/cpuprofile-summary.mjs <file.cpuprofile> [top=15]
// Make a profile with: node --cpu-prof --cpu-prof-dir /tmp/prof dist/src/cli.js quote ...
import { readFileSync } from "node:fs";

const [file, top = "15"] = process.argv.slice(2);
if (!file) throw new Error("usage: node bench/cpuprofile-summary.mjs <file.cpuprofile> [top]");
const profile = JSON.parse(readFileSync(file, "utf8"));
const byId = new Map(profile.nodes.map((node) => [node.id, node]));
const dt = new Map();
for (let i = 0; i < profile.samples.length; i += 1) dt.set(profile.samples[i], (dt.get(profile.samples[i]) ?? 0) + (profile.timeDeltas[i] ?? 0));

function bucket(node) {
  const url = node.callFrame.url;
  if (!url) return `(${node.callFrame.functionName || "native"})`;
  const pkg = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/.exec(url);
  if (pkg) return pkg[1];
  const own = /\/dist\/(.+)$/.exec(url);
  if (own) return own[1];
  return url.startsWith("node:") ? url : url.replace(/^file:\/\//, "");
}

const totals = new Map();
for (const [id, micros] of dt) {
  const key = bucket(byId.get(id));
  totals.set(key, (totals.get(key) ?? 0) + micros);
}
const all = [...totals.values()].reduce((sum, value) => sum + value, 0);
console.log(`total sampled ${(all / 1000).toFixed(1)} ms`);
for (const [key, micros] of [...totals].sort((a, b) => b[1] - a[1]).slice(0, Number(top))) {
  console.log(`${(micros / 1000).toFixed(1).padStart(8)} ms ${((micros / all) * 100).toFixed(1).padStart(5)}%  ${key}`);
}
