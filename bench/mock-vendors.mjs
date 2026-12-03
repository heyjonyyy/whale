// Local stand-in for 0x, Jupiter, LI.FI, KyberSwap, Velora, 1inch, and chain RPCs, on 127.0.0.1 only.
// Usage: node bench/mock-vendors.mjs [--port N] [--delay-ms N]
// Prints {"url": ...} once listening. GET /__bench/counts returns requests served per route; POST /__bench/reset clears them;
// GET /__bench/cpu returns the mock's own CPU time, so a scenario can tell whether the mock limited it.
import { createServer } from "node:http";
import { respond } from "./lib/vendors.mjs";

export function startMock({ port = 0, delayMs = 0 } = {}) {
  const counts = new Map();
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url === "/__bench/counts") return send(response, 200, JSON.stringify(Object.fromEntries(counts)));
      if (request.url === "/__bench/cpu") {
        const usage = process.cpuUsage();
        return send(response, 200, JSON.stringify({ cpuMs: (usage.user + usage.system) / 1000 }));
      }
      if (request.url === "/__bench/reset") {
        counts.clear();
        return send(response, 200, "{}");
      }
      const reply = respond(request.method, request.url, Buffer.concat(chunks).toString("utf8"));
      counts.set(reply.key, (counts.get(reply.key) ?? 0) + 1);
      if (delayMs > 0) setTimeout(() => send(response, reply.status, reply.body), delayMs);
      else send(response, reply.status, reply.body);
    });
  });
  server.keepAliveTimeout = 30_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) }));
  });
}

function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  response.end(body);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flag = (name, fallback) => {
    const index = process.argv.indexOf(name);
    return index < 0 ? fallback : Number(process.argv[index + 1]);
  };
  const mock = await startMock({ port: flag("--port", 0), delayMs: flag("--delay-ms", 0) });
  process.stdout.write(`${JSON.stringify({ url: mock.url })}\n`);
  process.on("SIGTERM", () => void mock.close().then(() => process.exit(0)));
}
