import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { apiKeyAuth, createBridge } from "../src/hosted-client.js";
import { writeCredentials, type Credentials } from "../src/login.js";
import { oauthAuth } from "../src/stdio-oauth.js";
import { readWithMode } from "./fixtures.js";

const ORIGIN = "https://whale.example";
const DEVICE_CODE = "devicecode".repeat(5);
const HOUR = 3600;
const ping = { jsonrpc: "2.0", id: 1, method: "ping" };

// A gateway that rotates refresh tokens and, like the real one, revokes the whole sign-in when one is used twice.
function fakeGateway() {
  let serial = 0;
  const live = { access: new Set<string>(), refresh: new Set<string>(), spent: new Set<string>() };
  const state = { approved: false, refreshes: 0, revoked: false, bearers: [] as string[] };
  const issue = () => {
    serial += 1;
    const pair = { access_token: `wat_${String(serial).padStart(16, "0")}_access`, refresh_token: `wrt_${String(serial).padStart(16, "0")}_refresh`, expires_in: HOUR, token_type: "Bearer" };
    live.access.add(pair.access_token);
    live.refresh.add(pair.refresh_token);
    return pair;
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const at = new URL(url).pathname;
    if (at === "/mcp") {
      const bearer = new Headers(init.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
      state.bearers.push(bearer);
      return live.access.has(bearer) ? json(200, { jsonrpc: "2.0", id: 1, result: {} }) : json(401, { error: "unauthorized" });
    }
    const form = new URLSearchParams(String(init.body));
    if (at === "/oauth/device_authorization") {
      return json(200, { device_code: DEVICE_CODE, user_code: "WDJB-MJHT", verification_uri: `${ORIGIN}/device`, expires_in: 600, interval: 5 });
    }
    if (form.get("grant_type") === "refresh_token") {
      state.refreshes += 1;
      const presented = form.get("refresh_token") ?? "";
      if (live.spent.has(presented)) {
        state.revoked = true;
        live.access.clear();
        live.refresh.clear();
      }
      if (!live.refresh.delete(presented)) return json(400, { error: "invalid_grant" });
      live.spent.add(presented);
      return json(200, issue());
    }
    if (form.get("device_code") === DEVICE_CODE) return state.approved ? json(200, issue()) : json(400, { error: "authorization_pending" });
    return json(400, { error: "invalid_request" });
  }) as typeof fetch;
  return { fetchImpl, state, live, issue };
}

async function signedIn(gateway: ReturnType<typeof fakeGateway>, expiresInMs: number, origin = ORIGIN): Promise<{ file: string; pair: ReturnType<ReturnType<typeof fakeGateway>["issue"]> }> {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "whale-stdio-oauth-")), "whale", "credentials");
  const pair = gateway.issue();
  const credentials: Credentials = { version: 1, gateway: origin, clientId: "whale-cli", accessToken: pair.access_token, refreshToken: pair.refresh_token, accessExpiresAt: new Date(Date.now() + expiresInMs).toISOString() };
  await writeCredentials(file, credentials);
  return { file, pair };
}

function forwarder(gateway: ReturnType<typeof fakeGateway>, file: string, logged: string[] = [], sleep?: (ms: number) => Promise<void>) {
  const auth = oauthAuth({ gatewayUrl: ORIGIN, credentialsPath: file, deviceName: "vps-01", log: (line) => logged.push(line), fetchImpl: gateway.fetchImpl, sleep: sleep ?? (async () => undefined) });
  return createBridge({ gatewayUrl: ORIGIN, auth, fetchImpl: gateway.fetchImpl });
}

test("a stored access token that is still fresh is sent as is, with no refresh", async () => {
  const gateway = fakeGateway();
  const { file, pair } = await signedIn(gateway, HOUR * 1000);
  assert.deepEqual(await forwarder(gateway, file)(ping), { jsonrpc: "2.0", id: 1, result: {} });
  assert.deepEqual([gateway.state.bearers, gateway.state.refreshes], [[pair.access_token], 0]);
});

test("an expiring access token is refreshed first, and the rotated refresh token replaces the old one in a 0600 file", async () => {
  const gateway = fakeGateway();
  const { file, pair } = await signedIn(gateway, 30_000);
  const logged: string[] = [];
  const reply = await forwarder(gateway, file, logged)(ping);
  assert.deepEqual(reply, { jsonrpc: "2.0", id: 1, result: {} });
  const { mode, json } = await readWithMode(file);
  assert.equal(mode, 0o600);
  assert.notEqual(json.refreshToken, pair.refresh_token);
  assert.ok(gateway.live.refresh.has(json.refreshToken as string));
  assert.deepEqual(gateway.state.bearers, [json.accessToken]);
  assert.ok(Date.parse(json.accessExpiresAt as string) > Date.now() + 59 * 60_000);
  assert.equal(await stat(`${file}.lock`).catch(() => null), null);
  assert.equal(logged.join("").includes("wrt_") || logged.join("").includes("wat_"), false);
});

test("a 401 renews the access token once and resends the message", async () => {
  const gateway = fakeGateway();
  const { file, pair } = await signedIn(gateway, HOUR * 1000);
  gateway.live.access.delete(pair.access_token);
  assert.deepEqual(await forwarder(gateway, file)(ping), { jsonrpc: "2.0", id: 1, result: {} });
  assert.equal(gateway.state.refreshes, 1);
  assert.equal(gateway.state.bearers.length, 2);
});

test("two forwarders sharing one file refresh once between them, so the gateway never sees a reused refresh token", async () => {
  const gateway = fakeGateway();
  const { file } = await signedIn(gateway, 0);
  const tick = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const [first, second] = [forwarder(gateway, file, [], tick), forwarder(gateway, file, [], tick)];
  const replies = await Promise.all([first(ping), second(ping), first({ ...ping, id: 2 }), second({ ...ping, id: 3 })]);
  assert.ok(replies.every((reply) => "result" in (reply as object)), JSON.stringify(replies));
  assert.equal(gateway.state.refreshes, 1);
  assert.equal(gateway.state.revoked, false);
});

test("with no stored sign-in the first call starts a device login and returns its code, and the next call after approval works", async () => {
  const gateway = fakeGateway();
  const file = path.join(await mkdtemp(path.join(tmpdir(), "whale-stdio-oauth-")), "whale", "credentials");
  const logged: string[] = [];
  let approve = () => {};
  const approval = new Promise<void>((resolve) => (approve = resolve));
  const bridge = forwarder(gateway, file, logged, () => approval);
  const first = (await bridge(ping)) as { error: { code: number; message: string } };
  assert.equal(first.error.code, -32001);
  assert.match(first.error.message, /^Sign in to the Whale gateway first\. .*https:\/\/whale\.example\/device .*WDJB-MJHT/);
  assert.equal(first.error.message.includes(DEVICE_CODE), false);
  assert.equal(((await bridge(ping)) as { error: { message: string } }).error.message, first.error.message);

  gateway.state.approved = true;
  approve();
  for (let tries = 0; tries < 100 && !(await stat(file).catch(() => null)); tries += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await bridge(ping), { jsonrpc: "2.0", id: 1, result: {} });
  assert.equal((await readWithMode(file)).mode, 0o600);
  const output = logged.join("");
  assert.match(output, /WDJB-MJHT/);
  assert.equal(output.includes(DEVICE_CODE) || output.includes("wat_") || output.includes("wrt_"), false);
});

test("a revoked refresh token drops the dead sign-in and starts a new device login", async () => {
  const gateway = fakeGateway();
  const { file, pair } = await signedIn(gateway, 0);
  gateway.live.refresh.delete(pair.refresh_token);
  const reply = (await forwarder(gateway, file, [], () => new Promise(() => {}))(ping)) as { error: { message: string } };
  assert.match(reply.error.message, /WDJB-MJHT/);
  assert.equal(reply.error.message.includes(pair.refresh_token), false);
  assert.equal(await stat(file).catch(() => null), null);
});

test("a sign-in stored for another gateway is never sent to this one", async () => {
  const gateway = fakeGateway();
  const { file } = await signedIn(gateway, HOUR * 1000, "https://other.example");
  const reply = (await forwarder(gateway, file)(ping)) as { error: { message: string } };
  assert.match(reply.error.message, /is for https:\/\/other\.example, not https:\/\/whale\.example/);
  assert.deepEqual(gateway.state.bearers, []);
});

test("an agent key never triggers a renewal", async () => {
  const gateway = fakeGateway();
  const reply = (await createBridge({ gatewayUrl: ORIGIN, auth: apiKeyAuth("whale_key"), fetchImpl: gateway.fetchImpl })(ping)) as { error: { message: string } };
  assert.match(reply.error.message, /refused this API key/);
  assert.deepEqual([gateway.state.bearers, gateway.state.refreshes], [["whale_key"], 0]);
});

const SERVER = fileURLToPath(new URL("../src/mcp-server.js", import.meta.url));

async function bearerSeenBy(extra: Record<string, string>): Promise<{ bearer: string; stderr: string }> {
  let bearer = "";
  const gateway = createServer((request, response) => {
    bearer = request.headers.authorization ?? "";
    response.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(WHALE_.*|XDG_CONFIG_HOME|SUPPORT_TIERS)$/.test(key)));
  const file = path.join(await mkdtemp(path.join(tmpdir(), "whale-stdio-oauth-")), "credentials");
  await writeCredentials(file, { version: 1, gateway: url, clientId: "whale-cli", accessToken: "wat_0000000000000001_stored", refreshToken: "wrt_0000000000000001_stored", accessExpiresAt: new Date(Date.now() + HOUR * 1000).toISOString() });
  const child = spawn(process.execPath, [SERVER], { env: { ...env, WHALE_GATEWAY_URL: url, WHALE_CREDENTIALS: file, ...extra } });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  await new Promise<void>((resolve) => {
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes("\n")) resolve();
    });
    child.stdin.write(`${JSON.stringify(ping)}\n`);
  });
  child.kill();
  gateway.close();
  assert.equal(JSON.parse(stdout).id, 1);
  assert.equal((await readFile(file, "utf8")).includes("wrt_0000000000000001_stored"), true);
  return { bearer, stderr };
}

test("the stdio server forwards with the agent key when one is set, and with the stored sign-in otherwise", async () => {
  assert.equal((await bearerSeenBy({ WHALE_API_KEY: "whale_000000000000_key" })).bearer, "Bearer whale_000000000000_key");
  const { bearer, stderr } = await bearerSeenBy({});
  assert.equal(bearer, "Bearer wat_0000000000000001_stored");
  assert.match(stderr, /WHALE_API_KEY is unset, so the forwarder signs in with /);
  assert.equal(/wat_|wrt_/.test(stderr), false);
});
