import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

// A clone is a run of at least MIN_TOKENS identical tokens (comments and whitespace ignored) in two places.
// 50 tokens is about five lines, the usual jscpd default. Below 40 the hits are import lists and zod field lists.
const MIN_TOKENS = 50;
// A window seen more often than this is boilerplate, such as a JSX attribute run, not a copied block.
const MAX_OCCURRENCES = 12;
const ROOTS = ["src", "web/src"];
const BASELINE = "scripts/duplicates-baseline.json";

function files(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

// The parser, not a bare scanner: a scanner alone loses its place after a template's \${ } and in JSX text.
function tokens(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const visit = (node) => {
    const children = node.getChildren(source);
    if (children.length === 0) {
      if (node.kind !== ts.SyntaxKind.EndOfFileToken) out.push({ text: node.getText(source), line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
      return;
    }
    for (const child of children) visit(child);
  };
  visit(source);
  return out;
}

function clones(sources) {
  const windows = new Map();
  sources.forEach((source, fileIndex) => {
    for (let i = 0; i + MIN_TOKENS <= source.tokens.length; i += 1) {
      const key = source.tokens.slice(i, i + MIN_TOKENS).map((token) => token.text).join("\u0000");
      const seen = windows.get(key);
      if (seen) seen.push([fileIndex, i]);
      else windows.set(key, [[fileIndex, i]]);
    }
  });
  const diagonals = new Map();
  for (const places of windows.values()) {
    if (places.length < 2 || places.length > MAX_OCCURRENCES) continue;
    for (let a = 0; a < places.length; a += 1) {
      for (let b = a + 1; b < places.length; b += 1) {
        const [[fa, ia], [fb, ib]] = [places[a], places[b]];
        const id = `${fa}:${fb}:${ib - ia}`;
        const run = diagonals.get(id);
        if (run) run.push(ia);
        else diagonals.set(id, [ia]);
      }
    }
  }
  const found = [];
  for (const [id, starts] of diagonals) {
    const [fa, fb, shift] = id.split(":").map(Number);
    starts.sort((x, y) => x - y);
    let first = starts[0];
    for (let k = 1; k <= starts.length; k += 1) {
      if (k < starts.length && starts[k] === starts[k - 1] + 1) continue;
      const last = starts[k - 1];
      const size = last - first + MIN_TOKENS;
      const { tokens: ta, file: a } = sources[fa];
      const { tokens: tb, file: b } = sources[fb];
      found.push({ pair: `${a} ~ ${b}`, size, at: `${a}:${ta[first].line}-${ta[first + size - 1].line} and ${b}:${tb[first + shift].line}-${tb[first + shift + size - 1].line}` });
      first = starts[k];
    }
  }
  return found;
}

const sources = ROOTS.flatMap((root) => files(root)).map((file) => ({ file: file.split(path.sep).join("/"), tokens: tokens(file) }));
const found = clones(sources);
const totals = {};
for (const clone of found) totals[clone.pair] = (totals[clone.pair] ?? 0) + clone.size;

const WHY = "Clones that were already in the tree when this check landed. Each entry may shrink, never grow, and no pair is added. Remove a clone by moving the shared part into one function, then run node scripts/check-duplicates.mjs --update.";
let saved = null;
try {
  saved = JSON.parse(readFileSync(BASELINE, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const baseline = saved?.pairs ?? {};

if (process.argv.includes("--update")) {
  // Only the first run may admit pairs. Later runs only lower or drop entries, so --update cannot hide a new clone.
  const kept = saved ? Object.entries(baseline).map(([pair, size]) => [pair, Math.min(size, totals[pair] ?? 0)]).filter(([, size]) => size > 0) : Object.entries(totals);
  const pairs = Object.fromEntries(kept.sort(([x], [y]) => x.localeCompare(y)));
  writeFileSync(BASELINE, `${JSON.stringify({ why: WHY, minTokens: MIN_TOKENS, pairs }, null, 2)}\n`);
  console.log(`wrote ${BASELINE} with ${Object.keys(pairs).length} file pairs`);
  process.exit(0);
}

const grown = Object.entries(totals).filter(([pair, size]) => size > (baseline[pair] ?? 0));
if (grown.length > 0) {
  const lines = grown.flatMap(([pair, size]) => [
    `${pair}: ${size} duplicated tokens, baseline ${baseline[pair] ?? 0}`,
    ...found.filter((clone) => clone.pair === pair).map((clone) => `  ${clone.size} tokens at ${clone.at}`),
  ]);
  console.error(`${lines.join("\n")}\nMove the shared part into one function both places call. ${BASELINE} only shrinks, so it cannot admit a new clone.`);
  process.exit(1);
}
const shrunk = Object.keys(baseline).filter((pair) => (totals[pair] ?? 0) < baseline[pair]);
const note = shrunk.length > 0 ? ` ${shrunk.length} baseline pairs shrank. Run node scripts/check-duplicates.mjs --update to lock that in.` : "";
console.log(`duplicates ok: no file pair has more than its baseline of clones of ${MIN_TOKENS} tokens or more.${note}`);
