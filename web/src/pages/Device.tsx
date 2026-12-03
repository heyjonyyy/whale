import { useState, type FormEvent } from "react";
import { api, ApiError, describe } from "../api.js";
import { AgentConsent, type Consent } from "../components/AgentConsent.js";

type DeviceRequest = { client: string; deviceName: string; requesterIp: string; createdAt: string; expiresAt: string };
type Step = { kind: "enter" } | { kind: "review"; code: string; request: DeviceRequest } | { kind: "done"; text: string };

const NOT_FOUND = "No pending sign-in has that code. It may have expired or been answered. Run `whale login` again for a new one.";

// RFC 8628's verification page. The code arrives typed by the owner or prefilled from the CLI's link, and the owner
// sees where the request came from before choosing a wallet and limits.
export function Device({ initialCode }: { initialCode: string }) {
  const [code, setCode] = useState(initialCode);
  const [step, setStep] = useState<Step>({ kind: "enter" });
  const [error, setError] = useState<string | null>(null);

  const lookUp = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      setStep({ kind: "review", code, request: await api<DeviceRequest>(`/api/device/${encodeURIComponent(code.trim())}`) });
    } catch (caught) {
      setError(caught instanceof ApiError && caught.status === 404 ? NOT_FOUND : describe(caught));
    }
  };
  const answered = step.kind === "review" ? encodeURIComponent(step.code.trim()) : "";
  const approve = async (consent: Consent) => {
    await api(`/api/device/${answered}/approve`, { method: "POST", body: consent });
    setStep({ kind: "done", text: "Connected. Go back to your terminal. `whale login` finishes on its own." });
  };
  const deny = async () => {
    await api(`/api/device/${answered}/deny`, { method: "POST", body: {} });
    setStep({ kind: "done", text: "Denied. The terminal that asked gets no access." });
  };

  if (step.kind === "done") return <p className="card">{step.text}</p>;
  if (step.kind === "review") {
    const { request } = step;
    return (
      <div className="card stack">
        <h1>Sign in {request.client} on {request.deviceName}</h1>
        <p className="mono">
          {request.client} on {request.deviceName} · {request.requesterIp} · started {new Date(request.createdAt).toLocaleTimeString()}
        </p>
        <p className="notice">Allow this only if you just ran `whale login` yourself and it printed this code. Whale never asks for a code by email or chat.</p>
        <AgentConsent defaultName={request.deviceName} returnTo={`/device?code=${encodeURIComponent(step.code)}`} retry="run `whale login` again" onAllow={approve} onDeny={deny} />
      </div>
    );
  }
  return (
    <form className="card stack" onSubmit={(event) => void lookUp(event)}>
      <h1>Enter the code from your server</h1>
      <p>Your VPS or SSH session printed it after `whale login`. It expires in 10 minutes.</p>
      <input className="mono" value={code} maxLength={16} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="WDJB-MJHT" aria-label="Code" onChange={(event) => setCode(event.target.value)} />
      <button className="primary" type="submit">
        Continue
      </button>
      <p className="muted">Only enter a code you started yourself. Whale never asks for it by email or chat.</p>
      {error ? <p className="error">{error}</p> : null}
    </form>
  );
}
