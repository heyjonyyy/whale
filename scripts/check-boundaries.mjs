import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.join(process.cwd(), "src");
const rules = [
  { from: /^(domain|chains|limits|quote-hop)\.ts$/, ban: /from "\.\/(executor|broadcast|aggregators|config|.*-server)/, why: "domain and chain tables import no service or engine module" },
  { from: /^(config|aggregators|broadcast|executor)\//, ban: /-server\.js"/, why: "engines import no HTTP server module" },
  { from: /^config\//, ban: /from "\.\.\/(broadcast|executor|managed-signer)/, why: "config imports no signing or sending module" },
  { from: /^gateway\//, ban: /from "\.\.\/(managed-signer|signer|keystore|signing-policy(?!\/turnkey\.js")|broadcast|executor|http)(\.js|\/)/, why: "the public gateway imports no signer, sender, or executor module" },
  { from: /^gateway-server\.ts$/, ban: /from "\.\/(managed-signer|signer|keystore|signing-policy(?!\/turnkey\.js")|broadcast|executor|http)(\.js|\/)/, why: "the public gateway imports no signer, sender, or executor module" },
  { from: /^db\//, ban: /from "\.\.\/(broadcast|executor|aggregators|managed-signer|signer|.*-server)/, why: "the database layer imports no engine, signer, or server module" },
];

function files(dir, base = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...files(full, rel));
    else if (name.endsWith(".ts")) out.push({ full, rel });
  }
  return out;
}

const staticImport = /^(?:import|export)\s+(?!type\b)(?:[^;]*?\s+from\s+)?"(\.[^"]+)\.js"/gm;

function cycles(graph) {
  const found = [];
  const state = new Map();
  const visit = (node, path) => {
    state.set(node, "open");
    for (const next of graph.get(node) ?? []) {
      if (state.get(next) === "open") {
        const loop = path.slice(path.indexOf(next));
        const start = loop.indexOf([...loop].sort()[0]);
        const ordered = [...loop.slice(start), ...loop.slice(0, start)];
        found.push([...ordered, ordered[0]].join(" -> "));
      }
      else if (!state.has(next)) visit(next, [...path, next]);
    }
    state.set(node, "done");
  };
  for (const node of graph.keys()) if (!state.has(node)) visit(node, [node]);
  return found;
}

const hits = [];
const graph = new Map();
for (const { full, rel } of files(root)) {
  const text = readFileSync(full, "utf8");
  for (const rule of rules) {
    if (rule.from.test(rel) && rule.ban.test(text)) hits.push(`${rel}: ${rule.why}`);
  }
  const deps = [...text.matchAll(staticImport)].map((match) => path.posix.join(path.posix.dirname(rel), `${match[1]}.ts`));
  graph.set(rel, deps);
}
for (const cycle of cycles(graph)) hits.push(`${cycle}: static imports form a cycle. Move the shared part into a module both can import`);
if (hits.length > 0) {
  console.error(hits.join("\n"));
  process.exit(1);
}
console.log("boundaries ok: domain, config, and engine layers keep their import rules, and no static imports form a cycle");
