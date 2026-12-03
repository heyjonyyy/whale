import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { FastifyInstance } from "fastify";
import { SESSION_MAX_MS } from "../src/gateway/accounts.js";
import { buildGateway } from "../src/gateway/app.js";
import { CHALLENGE_TTL_MS } from "../src/gateway/passkeys.js";
import { ApiError } from "../web/src/api.js";
import { passkeySignIn, type SignInDeps } from "../web/src/passkey-signin.js";
import { gatewayConfig, ORIGIN, signedInAccount } from "./gateway-fixtures.js";
import { migratedSchema, TEST_DATABASE_URL } from "./pg-schema.js";
import { softAuthenticator, type SoftAuthenticator } from "./webauthn-fixtures.js";

const RP = { rpId: "whale.example", origin: ORIGIN };
const ANON = { origin: ORIGIN };

async function harness() {
  const { pool, drop } = await migratedSchema();
  let clock = Date.now();
  const app = await buildGateway({ config: gatewayConfig(), pool, logger: false, keys: { key: async () => null }, executor: null, now: () => clock });
  const user = await signedInAccount(pool);
  const authenticator = softAuthenticator(RP);
  const options = (await app.inject({ method: "POST", url: "/api/passkeys/options", headers: user.headers, payload: {} })).json();
  assert.equal((await app.inject({ method: "POST", url: "/api/passkeys", headers: user.headers, payload: { credential: authenticator.register(options.challenge), label: "Laptop" } })).statusCode, 201);
  return { app, pool, user, authenticator, userHandle: options.user.id as string, advance: (ms: number) => (clock += ms), drop: async () => (await app.close(), await drop()) };
}

async function challenge(app: FastifyInstance): Promise<string> {
  return (await app.inject({ method: "POST", url: "/auth/passkey/options", headers: ANON, payload: {} })).json().challenge;
}

function signIn(app: FastifyInstance, credential: unknown, headers: Record<string, string> = ANON) {
  return app.inject({ method: "POST", url: "/auth/passkey", headers, payload: { credential } });
}

function sessionToken(setCookie: string | string[] | number | undefined): string {
  const match = /__Host-whale_session=([^;]+); Path=\/; Max-Age=(\d+); HttpOnly; Secure; SameSite=Lax/.exec(String(setCookie));
  assert.ok(match, `no session cookie in ${String(setCookie)}`);
  assert.equal(Number(match[2]), SESSION_MAX_MS / 1000);
  return match[1] as string;
}

test("a discoverable passkey signs in to its account with a hashed, expiring session, once per challenge", { skip: !TEST_DATABASE_URL }, async () => {
  const { app, pool, user, authenticator, userHandle, drop } = await harness();
  try {
    const options = (await app.inject({ method: "POST", url: "/auth/passkey/options", headers: ANON, payload: {} })).json();
    assert.deepEqual({ ...options, challenge: undefined }, { challenge: undefined, rpId: "whale.example", timeout: CHALLENGE_TTL_MS, userVerification: "required", allowCredentials: [] });
    const assertion = authenticator.assert(options.challenge);
    const reply = await signIn(app, { ...assertion, response: { ...assertion.response, userHandle } });
    assert.equal(reply.statusCode, 204);
    const token = sessionToken(reply.headers["set-cookie"]);

    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: `__Host-whale_session=${token}` } });
    assert.equal(me.json().accountId, user.accountId);
    const stored = await pool.query<{ token_hash: Buffer; expires_at: Date; created_at: Date }>("SELECT token_hash, expires_at, created_at FROM sessions WHERE account_id = $1 ORDER BY created_at DESC LIMIT 1", [user.accountId]);
    const row = stored.rows[0];
    assert.ok(row);
    assert.deepEqual(row.token_hash, createHash("sha256").update(token).digest());
    assert.ok(Math.abs(row.expires_at.getTime() - Date.now() - SESSION_MAX_MS) < 60_000);

    assert.equal((await signIn(app, assertion)).statusCode, 401);
    const counter = await pool.query("SELECT sign_count, last_used_at FROM passkeys");
    assert.equal(Number(counter.rows[0].sign_count), authenticator.counter);
    assert.ok(counter.rows[0].last_used_at);
    const audited = await pool.query("SELECT detail FROM audit_events WHERE account_id = $1 AND action = 'account.signed_in'", [user.accountId]);
    assert.deepEqual(audited.rows.map((entry) => entry.detail), [{ method: "passkey" }]);
  } finally {
    await drop();
  }
});

test("passkey sign-in refuses every assertion the WebAuthn checks reject, with one answer that names nothing", { skip: !TEST_DATABASE_URL }, async () => {
  const { app, pool, user, authenticator, drop } = await harness();
  try {
    assert.equal((await signIn(app, authenticator.assert(await challenge(app)))).statusCode, 204);
    const stored = authenticator.counter;
    const stranger = softAuthenticator(RP);
    const otherAccount = await signedInAccount(pool);
    const otherHandle = Buffer.from(otherAccount.accountId.replace(/-/g, ""), "hex").toString("base64url");
    const stepUp = (await app.inject({ method: "POST", url: "/api/passkeys/step-up", headers: user.headers, payload: { action: { kind: "x" } } })).json().challenge;
    const cases: [string, (fresh: string) => unknown][] = [
      ["another origin", (fresh) => authenticator.assert(fresh, { origin: "https://evil.example" })],
      ["another relying party", (fresh) => authenticator.assert(fresh, { rpId: "evil.example" })],
      ["no user verification", (fresh) => authenticator.assert(fresh, { flags: 0x01 })],
      ["a counter that did not move", (fresh) => authenticator.assert(fresh, { counter: stored })],
      ["a key that is not the stored one", (fresh) => authenticator.assert(fresh, { key: stranger.privateKey })],
      ["an unregistered passkey", (fresh) => stranger.assert(fresh)],
      ["a user handle for another account", (fresh) => {
        const assertion = authenticator.assert(fresh);
        return { ...assertion, response: { ...assertion.response, userHandle: otherHandle } };
      }],
      ["a step-up challenge", () => authenticator.assert(stepUp)],
      ["an invented challenge", () => authenticator.assert("z".repeat(43))],
    ];
    for (const [name, make] of cases) {
      const reply = await signIn(app, make(await challenge(app)));
      assert.equal(reply.statusCode, 401, name);
      assert.deepEqual(reply.json(), { error: "passkey_rejected" }, name);
      assert.equal(reply.headers["set-cookie"], undefined, name);
    }
    const sessions = await pool.query("SELECT count(*)::int AS n FROM sessions");
    assert.equal(sessions.rows[0].n, 3);
  } finally {
    await drop();
  }
});

test("a sign-in challenge expires, a closed account gets no session, and the route takes only same-origin, well-formed calls", { skip: !TEST_DATABASE_URL }, async () => {
  const { app, pool, user, authenticator, advance, drop } = await harness();
  try {
    const stale = await challenge(app);
    advance(CHALLENGE_TTL_MS + 1);
    assert.equal((await signIn(app, authenticator.assert(stale))).statusCode, 401);

    await pool.query("UPDATE accounts SET status = 'closed' WHERE id = $1", [user.accountId]);
    const reply = await signIn(app, authenticator.assert(await challenge(app)));
    assert.equal(reply.statusCode, 403);
    assert.deepEqual(reply.json(), { error: "closed" });
    assert.equal(reply.headers["set-cookie"], undefined);

    assert.deepEqual((await signIn(app, authenticator.assert(await challenge(app)), {})).json(), { error: "cross_origin" });
    assert.equal((await signIn(app, { id: "x" })).statusCode, 400);
  } finally {
    await drop();
  }
});

test("the dashboard's passkey button signs in through the gateway and surfaces a refusal", { skip: !TEST_DATABASE_URL }, async () => {
  const { app, authenticator, drop } = await harness();
  try {
    let cookie: string | null = null;
    const browser = (signer: SoftAuthenticator): SignInDeps => ({
      api: (async (path: string, init: { method?: string; body?: unknown } = {}) => {
        const reply = await app.inject({ method: (init.method ?? "GET") as "POST", url: path, headers: ANON, ...(init.body === undefined ? {} : { payload: init.body as object }) });
        if (reply.statusCode >= 400) throw new ApiError(reply.statusCode, reply.json().error, null);
        if (reply.headers["set-cookie"]) cookie = sessionToken(reply.headers["set-cookie"]);
        return reply.statusCode === 204 ? undefined : reply.json();
      }) as SignInDeps["api"],
      getAssertion: async (options) => {
        assert.deepEqual(options.allowCredentials, []);
        return signer.assert(options.challenge);
      },
    });
    await passkeySignIn(browser(authenticator));
    assert.ok(cookie);
    await assert.rejects(passkeySignIn(browser(softAuthenticator(RP))), (error) => error instanceof ApiError && error.code === "passkey_rejected");
  } finally {
    await drop();
  }
});
