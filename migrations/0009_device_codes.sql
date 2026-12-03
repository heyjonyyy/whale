-- OAuth device authorization grant (RFC 8628) for `whale login` on a machine with no browser.
-- The CLI is one public client of kind 'device'. It has no redirect URI, so the authorization-code flow never accepts it.

ALTER TABLE oauth_clients DROP CONSTRAINT oauth_clients_kind_check;
ALTER TABLE oauth_clients DROP CONSTRAINT oauth_clients_redirect_uris_check;
ALTER TABLE oauth_clients
  ADD CONSTRAINT oauth_clients_kind_check CHECK (kind IN ('registered', 'metadata_document', 'device')),
  ADD CONSTRAINT oauth_clients_redirect_uris_check CHECK (
    CASE WHEN kind = 'device' THEN cardinality(redirect_uris) = 0 ELSE cardinality(redirect_uris) BETWEEN 1 AND 5 END
  );

CREATE TABLE device_requests (
  user_code text PRIMARY KEY CHECK (user_code ~ '^[BCDFGHJKLMNPQRSTVWXZ]{8}$'),
  device_code_hash bytea NOT NULL UNIQUE CHECK (length(device_code_hash) = 32),
  client_id text NOT NULL REFERENCES oauth_clients (id),
  device_name text NOT NULL CHECK (length(device_name) BETWEEN 1 AND 64),
  requester_ip text NOT NULL CHECK (length(requester_ip) <= 64),
  resource text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'redeemed')),
  agent_id uuid REFERENCES agents (id),
  interval_seconds integer NOT NULL CHECK (interval_seconds BETWEEN 5 AND 60),
  polled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK ((status IN ('approved', 'redeemed')) = (agent_id IS NOT NULL))
);
CREATE INDEX device_requests_expires_idx ON device_requests (expires_at);
