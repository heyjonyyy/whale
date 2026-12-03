import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { mcpEndpoint, type GatewayAuth } from "./hosted-client.js";
import { CLI_CLIENT_ID, login, oauthError, postForm, tokens, writeCredentials, type Credentials } from "./login.js";

export type OAuthDeps = {
  gatewayUrl: string;
  credentialsPath: string;
  deviceName: string;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const stored = z.object({
  version: z.literal(1),
  gateway: z.string(),
  clientId: z.literal(CLI_CLIENT_ID),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  accessExpiresAt: z.iso.datetime(),
});

// A minute of slack so a token never expires between the check and the gateway reading it.
const EXPIRY_SLACK_MS = 60_000;
const LOCK_WAIT_MS = 20_000;
const LOCK_STALE_MS = 30_000;
const LOCK_POLL_MS = 50;

async function readStored(path: string): Promise<Credentials | null> {
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (text === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const parsed = stored.safeParse(json);
  if (!parsed.success) throw new Error(`the credentials in ${path} are not a Whale sign-in. Run \`whale login\` again`);
  return parsed.data;
}

// The gateway revokes the whole sign-in when a refresh token is used twice, so two forwarders sharing one file must
// never refresh at once. An exclusive lock file serializes them across processes.
async function withLock<T>(path: string, sleep: (ms: number) => Promise<void>, work: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (let waited = 0; ; waited += LOCK_POLL_MS) {
    try {
      await (await open(lock, "wx", 0o600)).close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const held = await stat(lock).catch(() => null);
      if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) await rm(lock, { force: true });
      else if (waited >= LOCK_WAIT_MS) throw new Error(`another Whale process has held ${lock} for too long`);
      else await sleep(LOCK_POLL_MS);
    }
  }
  try {
    return await work();
  } finally {
    await rm(lock, { force: true });
  }
}

// The gateway allows only the device grant for whale-cli, so this reuses `whale login` rather than a loopback redirect.
// Messages carry the user code at most. Tokens and the device code would let anyone holding the log act as the agent.
export function oauthAuth(deps: OAuthDeps): GatewayAuth {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const origin = new URL(mcpEndpoint(deps.gatewayUrl)).origin;
  let signingIn: { prompt: string | null; ready: Promise<void> } | null = null;
  let renewing: Promise<string> | null = null;

  function forThisGateway(credentials: Credentials | null): Credentials | null {
    if (credentials && credentials.gateway !== origin) {
      throw new Error(`the sign-in in ${deps.credentialsPath} is for ${credentials.gateway}, not ${origin}. Run \`whale login --gateway ${origin}\`, or set WHALE_CREDENTIALS to another file`);
    }
    return credentials;
  }

  // The first call starts the device login and waits for its code, so the agent can show the user where to approve.
  async function startSignIn(): Promise<never> {
    if (!signingIn) {
      const attempt: { prompt: string | null; ready: Promise<void> } = { prompt: null, ready: Promise.resolve() };
      let shown = () => {};
      attempt.ready = new Promise<void>((resolve) => (shown = resolve));
      signingIn = attempt;
      const write = (line: string) => {
        deps.log(line);
        if (attempt.prompt !== null) return;
        attempt.prompt = line.replace(/Waiting for approval …\s*$/, "").replace(/\s+/g, " ").trim();
        shown();
      };
      void login({ gatewayUrl: origin, deviceName: deps.deviceName, credentialsPath: deps.credentialsPath, fetchImpl, sleep, now, write }).then(
        () => undefined,
        (error: unknown) => deps.log(`whale: sign-in stopped: ${error instanceof Error ? error.message : "unknown error"}\n`),
      ).finally(() => {
        if (signingIn === attempt) signingIn = null;
        shown();
      });
    }
    const attempt = signingIn;
    await attempt.ready;
    throw new Error(attempt.prompt ? `Sign in to the Whale gateway first. ${attempt.prompt}` : `the gateway at ${origin} did not start a device login. Run \`whale login\``);
  }

  async function refresh(stale: string): Promise<string> {
    return withLock(deps.credentialsPath, sleep, async () => {
      const current = forThisGateway(await readStored(deps.credentialsPath));
      if (!current) return startSignIn();
      // Another forwarder may have rotated while this one waited for the lock.
      if (current.accessToken !== stale && Date.parse(current.accessExpiresAt) - now() > EXPIRY_SLACK_MS) return current.accessToken;
      const answer = await postForm(fetchImpl, `${origin}/oauth/token`, { grant_type: "refresh_token", refresh_token: current.refreshToken, client_id: CLI_CLIENT_ID });
      const granted = tokens.safeParse(answer.body);
      if (answer.status === 200 && granted.success) {
        await writeCredentials(deps.credentialsPath, {
          ...current,
          accessToken: granted.data.access_token,
          refreshToken: granted.data.refresh_token,
          accessExpiresAt: new Date(now() + granted.data.expires_in * 1000).toISOString(),
        });
        return granted.data.access_token;
      }
      if (oauthError.safeParse(answer.body).data?.error === "invalid_grant") {
        // A dead refresh token is worth nothing, so a fresh device login replaces it.
        await rm(deps.credentialsPath, { force: true });
        return startSignIn();
      }
      throw new Error(`the gateway refused to refresh the sign-in (HTTP ${answer.status})`);
    });
  }

  function renew(stale: string): Promise<string> {
    renewing ??= refresh(stale).finally(() => {
      renewing = null;
    });
    return renewing;
  }

  async function token(): Promise<string> {
    if (renewing) return renewing;
    const current = forThisGateway(await readStored(deps.credentialsPath));
    if (!current) return startSignIn();
    if (Date.parse(current.accessExpiresAt) - now() > EXPIRY_SLACK_MS) return current.accessToken;
    return renew(current.accessToken);
  }

  return { token, renew, label: "this sign-in" };
}
