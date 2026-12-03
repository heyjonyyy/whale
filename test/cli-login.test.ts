import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { credentialsPath, login } from "../src/login.js";
import { readWithMode } from "./fixtures.js";

const DEVICE_CODE = "d".repeat(43);
const TOKENS = { access_token: "wat_0123456789abcdef_access", refresh_token: "wrt_0123456789abcdef_refresh", expires_in: 3600, token_type: "Bearer", scope: "wallet" };
const STARTED = {
  device_code: DEVICE_CODE,
  user_code: "WDJB-MJHT",
  verification_uri: "https://whale.example/device",
  verification_uri_complete: "https://whale.example/device?code=WDJB-MJHT",
  expires_in: 600,
  interval: 5,
};

function gateway(answers: Array<Record<string, unknown>>) {
  const posts: Array<{ url: string; body: URLSearchParams }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    posts.push({ url, body: new URLSearchParams(String(init.body)) });
    const answer = url.endsWith("/oauth/device_authorization") ? STARTED : (answers.shift() ?? { error: "authorization_pending" });
    return new Response(JSON.stringify(answer), { status: "error" in answer ? 400 : 200 });
  }) as typeof fetch;
  return { fetchImpl, posts };
}

async function tempPath(): Promise<string> {
  return path.join(await mkdtemp(path.join(tmpdir(), "whale-cli-login-")), "config", "credentials");
}

test("login polls at the gateway's interval, backs off on slow_down, and writes a 0600 file over a wider one", async () => {
  const { fetchImpl, posts } = gateway([{ error: "authorization_pending" }, { error: "slow_down" }, TOKENS]);
  const file = await tempPath();
  await login({ gatewayUrl: "https://whale.example", deviceName: "vps-01", credentialsPath: file, write: () => undefined, fetchImpl, sleep: async () => undefined });
  await writeFile(file, "{}", { mode: 0o644 });

  const waits: number[] = [];
  const printed: string[] = [];
  const again = gateway([{ error: "authorization_pending" }, { error: "slow_down" }, TOKENS]);
  let clock = 0;
  const stored = await login({
    gatewayUrl: "https://whale.example/",
    deviceName: "vps-01",
    credentialsPath: file,
    write: (line) => printed.push(line),
    fetchImpl: again.fetchImpl,
    sleep: async (ms) => void waits.push(ms),
    now: () => (clock += 1000),
  });

  assert.deepEqual(waits, [5000, 5000, 10000]);
  assert.equal(posts[0]?.url, "https://whale.example/oauth/device_authorization");
  assert.deepEqual([posts[0]?.body.get("client_id"), posts[0]?.body.get("device_name")], ["whale-cli", "vps-01"]);
  assert.equal(posts[1]?.body.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
  const { mode, json: onDisk } = await readWithMode(file);
  assert.equal(mode, 0o600);
  assert.deepEqual([onDisk.accessToken, onDisk.refreshToken, onDisk.clientId], [TOKENS.access_token, TOKENS.refresh_token, "whale-cli"]);
  assert.equal(stored.gateway, "https://whale.example");
  const output = printed.join("");
  assert.match(output, /WDJB-MJHT/);
  assert.match(output, /https:\/\/whale\.example\/device/);
  for (const secret of [DEVICE_CODE, TOKENS.access_token, TOKENS.refresh_token]) assert.ok(!output.includes(secret));
});

test("login stops on a denial or expiry with a fixed line, and writes nothing", async () => {
  const file = await tempPath();
  const denied = gateway([{ error: "access_denied", error_description: "attacker text wat_secret" }]);
  await assert.rejects(login({ gatewayUrl: "https://whale.example", deviceName: "x", credentialsPath: file, write: () => undefined, fetchImpl: denied.fetchImpl, sleep: async () => undefined }), /denied on the dashboard\.$/);
  const expired = gateway([{ error: "expired_token" }]);
  await assert.rejects(login({ gatewayUrl: "https://whale.example", deviceName: "x", credentialsPath: file, write: () => undefined, fetchImpl: expired.fetchImpl, sleep: async () => undefined }), /expired/);
  await assert.rejects(stat(file), { code: "ENOENT" });
  await assert.rejects(login({ gatewayUrl: "http://whale.example", deviceName: "x", credentialsPath: file, write: () => undefined, fetchImpl: denied.fetchImpl }), /https/);
});

test("credentials live under XDG_CONFIG_HOME, or WHALE_CREDENTIALS when set", () => {
  assert.equal(credentialsPath({ XDG_CONFIG_HOME: "/cfg" }), path.join("/cfg", "whale", "credentials"));
  assert.equal(credentialsPath({ WHALE_CREDENTIALS: "/x/creds", XDG_CONFIG_HOME: "/cfg" }), "/x/creds");
});

test("`cli.js login` with no gateway names the setting it needs", async () => {
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const env = { PATH: process.env.PATH ?? "", HOME: tmpdir() };
  const failed = await promisify(execFile)(process.execPath, [cli, "login"], { env }).then(
    () => null,
    (error: { code: number; stderr: string }) => error,
  );
  assert.equal(failed?.code, 1);
  assert.match(failed?.stderr ?? "", /WHALE_GATEWAY_URL or pass --gateway/);
});
