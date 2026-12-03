import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/check-boundaries.mjs", import.meta.url));

function check(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "whale-boundaries-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, "src", name)), { recursive: true });
      writeFileSync(path.join(dir, "src", name), text);
    }
    const run = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8" });
    return { status: run.status, output: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a static import cycle through a barrel fails the boundary check and names the path", () => {
  const result = check({
    "policy.ts": 'export * from "./policy/turnkey.js";\nexport const LIMIT = 1;\n',
    "policy/turnkey.ts": 'import { LIMIT } from "../policy.js";\nexport const rendered = LIMIT;\n',
  });
  assert.equal(result.status, 1);
  assert.match(result.output, /policy\.ts -> policy\/turnkey\.ts -> policy\.ts: static imports form a cycle/);
});

test("type-only and dynamic imports do not count as a cycle", () => {
  const result = check({
    "a.ts": 'import type { B } from "./b.js";\nexport type A = { b: B };\nexport const load = () => import("./b.js");\n',
    "b.ts": 'import { load } from "./a.js";\nexport type B = number;\nexport const again = load;\n',
  });
  assert.equal(result.status, 0, result.output);
});

test("the repository has no import cycle and keeps its layer rules", () => {
  const run = spawnSync(process.execPath, [SCRIPT], { cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});
