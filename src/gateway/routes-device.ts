import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { z } from "zod";
import type { GatewayConfig } from "./config.js";
import { approveDevice, denyDevice, DEVICE_CLIENT, DEVICE_TTL_MS, displayUserCode, normalizeUserCode, pendingDevice, POLL_INTERVAL_SECONDS, startDevice } from "./device-store.js";
import { perMinute, requireSession } from "./http.js";
import { consentOf, frozen } from "./routes-oauth.js";

const startBody = z.object({ client_id: z.string(), device_name: z.string().optional(), scope: z.string().optional() });
const codeParam = z.object({ code: z.string().max(16) });
const PRINTABLE_NAME = /^[\x20-\x7e]{1,64}$/;

function codeOf(params: unknown): string | null {
  const parsed = codeParam.safeParse(params);
  return parsed.success ? normalizeUserCode(parsed.data.code) : null;
}

// RFC 8628. The CLI starts a request here, the owner approves it on /device with their session, and the CLI polls
// /oauth/token for the tokens. The device name is the CLI's own claim, so the page shows it next to the address it came from.
export function registerDeviceRoutes(app: FastifyInstance, { config, pool, now }: { config: GatewayConfig; pool: pg.Pool; now: () => number }): void {
  const resource = new URL("/mcp", config.publicUrl).toString();

  app.post("/oauth/device_authorization", { config: perMinute(10) }, async (request, reply) => {
    reply.header("cache-control", "no-store").header("pragma", "no-cache");
    const body = startBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_request" });
    if (body.data.client_id !== DEVICE_CLIENT.id) return reply.code(400).send({ error: "invalid_client" });
    if (body.data.scope !== undefined && body.data.scope !== "wallet") return reply.code(400).send({ error: "invalid_scope" });
    const name = body.data.device_name?.trim() ?? "";
    const started = await startDevice(pool, { deviceName: PRINTABLE_NAME.test(name) ? name : "unnamed device", requesterIp: request.ip, resource }, now());
    const verification = new URL("/device", config.publicUrl);
    const complete = new URL(verification);
    complete.searchParams.set("code", displayUserCode(started.userCode));
    return {
      device_code: started.deviceCode,
      user_code: displayUserCode(started.userCode),
      verification_uri: verification.toString(),
      verification_uri_complete: complete.toString(),
      expires_in: DEVICE_TTL_MS / 1000,
      interval: POLL_INTERVAL_SECONDS,
    };
  });

  app.get("/api/device/:code", { config: perMinute(20) }, async (request, reply) => {
    const session = await requireSession(pool, request, reply);
    if (!session) return reply;
    const code = codeOf(request.params);
    const pending = code ? await pendingDevice(pool, code, now()) : null;
    if (!pending) return reply.code(404).send({ error: "not_found" });
    return { client: DEVICE_CLIENT.name, ...pending };
  });

  app.post("/api/device/:code/approve", { config: perMinute(10) }, async (request, reply) => {
    const consent = await consentOf(pool, request, reply, codeOf);
    if (!consent) return reply;
    const approved = await approveDevice(pool, { ...consent.input, userCode: consent.key }, now());
    if (!approved) return reply.code(404).send({ error: "not_found" });
    if (approved !== true) return frozen(reply, config, consent.input.walletId, "run `whale login` again");
    return { approved: true };
  });

  app.post("/api/device/:code/deny", { config: perMinute(10) }, async (request, reply) => {
    const session = await requireSession(pool, request, reply);
    if (!session) return reply;
    const code = codeOf(request.params);
    if (!code || !(await denyDevice(pool, code, now()))) return reply.code(404).send({ error: "not_found" });
    return { denied: true };
  });
}
