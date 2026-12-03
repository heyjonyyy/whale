import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/check-duplicates.mjs", import.meta.url));

const block = (name: string) => `export function ${name}(rows: { id: string; amount: bigint; chainKey: string }[], cap: bigint): string[] {
  const out: string[] = [];
  for (const row of rows) {
    if (row.amount > cap) out.push(\`\${row.chainKey}:\${row.id} is over the cap by \${(row.amount - cap).toString()}\`);
    else if (row.amount === 0n) out.push(\`\${row.chainKey}:\${row.id} is empty\`);
  }
  return out.sort((a, b) => a.localeCompare(b));
}
`;

function tree() {
  const dir = mkdtempSync(path.join(tmpdir(), "whale-duplicates-"));
  mkdirSync(path.join(dir, "src"));
  mkdirSync(path.join(dir, "scripts"));
  const write = (name: string, text: string) => writeFileSync(path.join(dir, name), text);
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: "utf8" });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  const baseline = () => (JSON.parse(readFileSync(path.join(dir, "scripts/duplicates-baseline.json"), "utf8")) as { pairs: Record<string, number> }).pairs;
  return { write, run, baseline, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a copied block fails the check and names both places", () => {
  const t = tree();
  try {
    t.write("src/a.ts", block("overCap"));
    assert.equal(t.run().status, 0);
    t.write("src/b.ts", `export const unrelated = 1;\n${block("overCapToo")}`);
    const result = t.run();
    assert.equal(result.status, 1);
    assert.match(result.output, /src\/a\.ts ~ src\/b\.ts: \d+ duplicated tokens, baseline 0/);
    assert.match(result.output, /at src\/a\.ts:1-\d+ and src\/b\.ts:2-\d+/);
  } finally {
    t.done();
  }
});

test("comments and whitespace do not hide a copy", () => {
  const t = tree();
  try {
    t.write("src/a.ts", block("overCap"));
    t.write("src/b.ts", block("overCap").replace("const out", "// why: callers sort again\n  const   out").replaceAll("\n", "\n\n"));
    assert.equal(t.run().status, 1);
  } finally {
    t.done();
  }
});

test("a baseline admits the clones it lists, fails when one grows or a new pair appears, and --update only lowers it", () => {
  const t = tree();
  try {
    t.write("src/a.ts", block("overCap"));
    t.write("src/b.ts", block("overCap"));
    assert.equal(t.run("--update").status, 0);
    const [[pair, size]] = Object.entries(t.baseline());
    assert.equal(pair, "src/a.ts ~ src/b.ts");
    assert.equal(t.run().status, 0);
    t.write("src/c.ts", block("overCap"));
    assert.equal(t.run().status, 1);
    assert.equal(t.run("--update").status, 0);
    assert.deepEqual(t.baseline(), { [pair]: size });
    assert.equal(t.run().status, 1);
    t.write("src/c.ts", "export const c = 1;\n");
    t.write("src/b.ts", `${block("overCap")}${block("overCap").replace("overCap", "again")}`);
    assert.equal(t.run().status, 1, "a pair that grows past its baseline fails");
    t.write("src/b.ts", "export const b = 1;\n");
    assert.match(t.run().output, /1 baseline pairs shrank/);
    assert.equal(t.run("--update").status, 0);
    assert.deepEqual(t.baseline(), {});
  } finally {
    t.done();
  }
});
