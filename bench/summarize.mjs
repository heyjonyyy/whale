// Merges several run.mjs --json outputs into one table: per row, the median of the run medians and their range.
// With "--", compares set A (before) with set B (after).
// Usage: node bench/summarize.mjs a1.json a2.json a3.json [-- b1.json b2.json b3.json] [--markdown]
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const markdown = args.includes("--markdown");
const files = args.filter((arg) => arg !== "--markdown");
const split = files.indexOf("--");
const sets = split < 0 ? [files] : [files.slice(0, split), files.slice(split + 1)];
if (sets[0].length === 0) throw new Error("usage: node bench/summarize.mjs a1.json [a2.json ...] [-- b1.json ...] [--markdown]");

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function load(paths) {
  const rows = new Map();
  const loads = [];
  for (const path of paths) {
    const run = JSON.parse(readFileSync(path, "utf8"));
    loads.push(`${run.machine.loadavg[0]}->${run.machine.loadavgEnd[0]}`);
    for (const row of run.rows) {
      const entry = rows.get(row.name) ?? { unit: row.unit, n: row.n, medians: [], p95s: [], errors: 0, work: new Set() };
      entry.medians.push(row.median);
      entry.p95s.push(row.p95);
      entry.errors += row.errors;
      entry.work.add(row.work);
      rows.set(row.name, entry);
    }
  }
  return { rows, loads, sha: JSON.parse(readFileSync(paths[0], "utf8")).machine.sha };
}

const fmt = (value, unit) => (value === undefined ? "-" : unit === "us" ? value.toFixed(1) : value.toFixed(value < 10 ? 2 : 1));
const [a, b] = sets.map(load);
const header = b ? ["row", "unit", "A median", "A range", "B median", "B range", "B/A", "err"] : ["row", "unit", "n/run", "median", "run range", "p95", "err", "work"];
const lines = [...a.rows].map(([name, entry]) => {
  const range = (item) => `${fmt(Math.min(...item.medians), item.unit)}-${fmt(Math.max(...item.medians), item.unit)}`;
  if (!b) return [name, entry.unit, String(entry.n), fmt(median(entry.medians), entry.unit), range(entry), fmt(median(entry.p95s), entry.unit), String(entry.errors), [...entry.work].join(" / ")];
  const other = b.rows.get(name);
  if (!other) return [name, entry.unit, fmt(median(entry.medians), entry.unit), range(entry), "-", "-", "-", String(entry.errors)];
  const ratio = median(other.medians) / median(entry.medians);
  return [name, entry.unit, fmt(median(entry.medians), entry.unit), range(entry), fmt(median(other.medians), other.unit), range(other), ratio.toFixed(2), String(entry.errors + other.errors)];
});
console.log(`A: ${sets[0].length} runs @ ${a.sha}, loadavg ${a.loads.join(" ")}${b ? `\nB: ${sets[1].length} runs @ ${b.sha}, loadavg ${b.loads.join(" ")}` : ""}`);
if (markdown) {
  console.log(`| ${header.join(" | ")} |\n|${header.map(() => " --- ").join("|")}|`);
  for (const line of lines) console.log(`| ${line.join(" | ")} |`);
} else {
  const widths = header.map((title, index) => Math.max(title.length, ...lines.map((line) => line[index].length)));
  for (const line of [header, ...lines]) console.log(line.map((cell, index) => (index === 0 ? cell.padEnd(widths[index]) : cell.padStart(widths[index]))).join("  "));
}
