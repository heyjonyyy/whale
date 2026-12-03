// Loaded with --import into every whale child and imported by every in-process scenario.
// Any TCP connect or DNS lookup to a host other than loopback throws and prints BENCH-NET-BLOCKED to stderr,
// so a leaked vendor URL fails the run instead of reaching the internet.
import dns from "node:dns";
import net from "node:net";

const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost|::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;

function refuse(host, port) {
  const target = `${host}:${port ?? ""}`;
  process.stderr.write(`BENCH-NET-BLOCKED ${target}\n`);
  globalThis.__benchBlocked = (globalThis.__benchBlocked ?? 0) + 1;
  throw new Error(`bench net guard blocked ${target}`);
}

function targetOf(args) {
  const first = args[0];
  if (Array.isArray(first)) return first[0] ?? {};
  if (first !== null && typeof first === "object") return first;
  if (typeof first === "number" || /^\d+$/.test(String(first))) return { port: first, host: typeof args[1] === "string" ? args[1] : undefined };
  return { path: first };
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const target = targetOf(args);
  if (!target.path) {
    const host = target.host ?? "localhost";
    if (!LOOPBACK.test(host)) refuse(host, target.port);
  }
  return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function guardedLookup(hostname, ...rest) {
  if (!LOOPBACK.test(String(hostname))) refuse(hostname, "dns");
  return lookup.call(this, hostname, ...rest);
};
const lookupPromise = dns.promises.lookup;
dns.promises.lookup = function guardedLookupPromise(hostname, ...rest) {
  if (!LOOPBACK.test(String(hostname))) refuse(hostname, "dns");
  return lookupPromise.call(this, hostname, ...rest);
};
