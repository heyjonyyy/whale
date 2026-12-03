// Preload with --import to count the modules a process loads, grouped by package, printed to stderr at exit.
import { registerHooks } from "node:module";
const counts = new Map();
registerHooks({
  load(url, context, nextLoad) {
    const key = url.startsWith("node:") ? "node:" : (url.match(/node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/)?.[1] ?? "whale");
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return nextLoad(url, context);
  },
});
process.on("exit", () => {
  const rows = [...counts].sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  process.stderr.write(`modules ${total}: ${rows.map(([k, n]) => `${k}=${n}`).join(" ")}\n`);
});
