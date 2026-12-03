import { useEffect, useState } from "react";
import { api, ApiError, describe, type Limits, type Me, type Wallet } from "../api.js";
import { agentScope, type Scope } from "../scope.js";
import { googleStart } from "../pages/Login.js";
import { LimitsFields, limitsFrom } from "./LimitsFields.js";

export type Consent = { walletId: string; name: string; limits: Limits | null };

// The owner's half of every agent connection, OAuth or device code: pick a wallet, name the agent, set limits inside
// the wallet policy, and see what the agent can and cannot do before allowing it.
export function AgentConsent(props: { defaultName: string; returnTo: string; retry: string; onAllow: (consent: Consent) => Promise<void>; onDeny: () => Promise<void> }) {
  const { defaultName, returnTo, retry } = props;
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [frozen, setFrozen] = useState(0);
  const [walletId, setWalletId] = useState("");
  const [name, setName] = useState(defaultName.trim().slice(0, 64));
  const [limits, setLimits] = useState<Limits | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Me>("/api/me")
      .then((reply) => {
        setMe(reply);
        return api<{ wallets: Wallet[] }>("/api/wallets");
      })
      .then((reply) => {
        const usable = reply.wallets.filter((wallet) => wallet.status === "active" || wallet.status === "pending");
        setWallets(usable);
        setFrozen(reply.wallets.filter((wallet) => wallet.status === "frozen").length);
        const first = usable[0];
        if (first) {
          setWalletId(first.id);
          setLimits(limitsFrom(first.policy));
        }
      })
      .catch((caught: unknown) => (caught instanceof ApiError && caught.status === 401 ? setMe(null) : setError(describe(caught))));
  }, []);

  const answer = (action: () => Promise<void>) => async () => {
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(describe(caught));
    }
  };
  const allow = answer(() => props.onAllow({ walletId, name, limits }));
  const deny = answer(props.onDeny);
  const chosen = wallets.find((wallet) => wallet.id === walletId);

  if (me === undefined && !error) return <p className="muted">Loading…</p>;
  return (
    <>
      {me === null ? (
        <div className="row">
          <a className="button primary" href={googleStart(returnTo)}>
            Continue with Google
          </a>
          <button onClick={() => void deny()}>Deny</button>
        </div>
      ) : wallets.length === 0 && frozen > 0 ? (
        <p>A frozen wallet cannot take a connection. Unfreeze one from the Wallets page with your passkey, then {retry}.</p>
      ) : wallets.length === 0 ? (
        <p>You have no wallet yet. Create one from the Wallets page, then {retry}.</p>
      ) : (
        <>
          <label>
            Wallet
            <select
              value={walletId}
              onChange={(event) => {
                setWalletId(event.target.value);
                const next = wallets.find((wallet) => wallet.id === event.target.value);
                if (next) setLimits(limitsFrom(next.policy));
              }}
            >
              {wallets.map((wallet) => (
                <option key={wallet.id} value={wallet.id}>
                  {wallet.label} ({wallet.status})
                </option>
              ))}
            </select>
          </label>
          <label>
            Agent name
            <input value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />
          </label>
          {chosen && limits ? <LimitsFields policy={chosen.policy} value={limits} onChange={setLimits} /> : null}
          {chosen && limits ? <ScopeList name={name || defaultName} scope={agentScope(chosen.policy, limits)} /> : null}
          <div className="row">
            <button className="primary" onClick={() => void allow()}>
              Allow
            </button>
            <button onClick={() => void deny()}>Deny</button>
          </div>
        </>
      )}
      {error ? <p className="error">{error}</p> : null}
    </>
  );
}

function ScopeList({ name, scope }: { name: string; scope: Scope }) {
  return (
    <div className="grid">
      <section aria-label={`What ${name} can do`}>
        <h2>{name} can</h2>
        <ul>
          {scope.can.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      <section aria-label={`What ${name} cannot do`}>
        <h2>{name} cannot</h2>
        <ul>
          {scope.cannot.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
