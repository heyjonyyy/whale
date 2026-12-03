import { api } from "./api.js";
import { getAssertion, type RequestOptions } from "./webauthn.js";

export type SignInDeps = { api: typeof api; getAssertion: typeof getAssertion };

// The session cookie arrives with the 204, so the caller only has to reload into the dashboard.
export async function passkeySignIn(deps: SignInDeps = { api, getAssertion }): Promise<void> {
  const options = await deps.api<RequestOptions>("/auth/passkey/options", { method: "POST", body: {} });
  await deps.api("/auth/passkey", { method: "POST", body: { credential: await deps.getAssertion(options) } });
}
