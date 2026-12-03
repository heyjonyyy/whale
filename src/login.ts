import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, rename, rm } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { mcpEndpoint } from "./hosted-client.js";

export const CLI_CLIENT_ID = "whale-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REQUEST_TIMEOUT_MS = 15_000;

const started = z.object({
  device_code: z.string().min(1),
  user_code: z.string().regex(/^[A-Z]{4}-[A-Z]{4}$/),
  verification_uri: z.url(),
  verification_uri_complete: z.url().optional(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive().default(5),
});
export const tokens = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1), expires_in: z.number().int().positive(), token_type: z.literal("Bearer") });
export const oauthError = z.object({ error: z.string() });

export type Credentials = { version: 1; gateway: string; clientId: string; accessToken: string; refreshToken: string; accessExpiresAt: string };
export type LoginDeps = {
  gatewayUrl: string;
  deviceName: string;
  credentialsPath: string;
  write: (line: string) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

// The gateway's error text never reaches the terminal, so only these fixed lines do.
const STOPPED: Record<string, string> = {
  access_denied: "The request was denied on the dashboard.",
  expired_token: "The code expired before it was approved. Run `whale login` again.",
};

export function credentialsPath(env: NodeJS.ProcessEnv): string {
  if (env.WHALE_CREDENTIALS) return env.WHALE_CREDENTIALS;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "whale", "credentials");
}

// Written to a fresh 0600 file and renamed over the old one, so no reader ever sees a wider mode or half a file.
export async function writeCredentials(path: string, credentials: Credentials): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(`${JSON.stringify(credentials, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await chmod(path, 0o600);
}

export async function postForm(fetchImpl: typeof fetch, url: string, fields: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: null };
  }
}

// RFC 8628 from the device's side: start, show the code, poll at the interval the gateway sets, and keep the tokens
// in a 0600 file. Neither token nor the device code is ever written to the terminal.
export async function login(deps: LoginDeps): Promise<Credentials> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const origin = new URL(mcpEndpoint(deps.gatewayUrl)).origin;

  const start = await postForm(fetchImpl, `${origin}/oauth/device_authorization`, { client_id: CLI_CLIENT_ID, scope: "wallet", device_name: deps.deviceName });
  const device = started.safeParse(start.body);
  if (start.status !== 200 || !device.success) throw new Error(`the gateway at ${origin} did not start a device login (HTTP ${start.status})`);
  const { device_code: deviceCode, user_code: userCode, verification_uri: verificationUri, expires_in: expiresIn } = device.data;

  deps.write(`On any phone or computer, open:\n  ${verificationUri}\nand enter:\n  ${userCode}\n  code expires in ${Math.round(expiresIn / 60)} minutes\nWaiting for approval …\n`);
  const deadline = now() + expiresIn * 1000;
  let interval = device.data.interval;
  while (now() < deadline) {
    await sleep(interval * 1000);
    const poll = await postForm(fetchImpl, `${origin}/oauth/token`, { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: CLI_CLIENT_ID });
    const granted = tokens.safeParse(poll.body);
    if (poll.status === 200 && granted.success) {
      const credentials: Credentials = {
        version: 1,
        gateway: origin,
        clientId: CLI_CLIENT_ID,
        accessToken: granted.data.access_token,
        refreshToken: granted.data.refresh_token,
        accessExpiresAt: new Date(now() + granted.data.expires_in * 1000).toISOString(),
      };
      await writeCredentials(deps.credentialsPath, credentials);
      deps.write(`✓ Connected to ${origin}\n✓ Tokens stored in ${deps.credentialsPath} (0600) · access ${Math.round(granted.data.expires_in / 60)} min, refresh rotates\n`);
      return credentials;
    }
    const error = oauthError.safeParse(poll.body).data?.error;
    if (error === "slow_down") interval += 5;
    else if (error !== "authorization_pending") throw new Error(STOPPED[error ?? ""] ?? `the gateway refused the device login (HTTP ${poll.status})`);
  }
  throw new Error(STOPPED.expired_token);
}

function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index < 0 ? undefined : argv[index + 1];
}

export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const gatewayUrl = flag(argv, "--gateway") ?? env.WHALE_GATEWAY_URL;
  if (!gatewayUrl) throw new Error("set WHALE_GATEWAY_URL or pass --gateway <url> to name the Whale gateway to sign in to");
  const deviceName = (flag(argv, "--name") ?? hostname()).trim().slice(0, 64);
  await login({ gatewayUrl, deviceName, credentialsPath: credentialsPath(env), write: (line) => process.stdout.write(line) });
}
