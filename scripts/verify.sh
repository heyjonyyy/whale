#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

pg_bin=$(dirname "$(command -v initdb 2>/dev/null || ls -d /usr/lib/postgresql/*/bin/initdb | sort -V | tail -n 1)")
pg_data=$(mktemp -d)
pg_port=54331
"$pg_bin/initdb" -D "$pg_data" -U postgres -A trust >/dev/null
"$pg_bin/pg_ctl" -D "$pg_data" -l "$pg_data/log" -o "-p $pg_port -k $pg_data -c listen_addresses=127.0.0.1" -w start >/dev/null
trap '"$pg_bin/pg_ctl" -D "$pg_data" -m fast -w stop >/dev/null; rm -rf "$pg_data"' EXIT
"$pg_bin/createdb" -h 127.0.0.1 -p "$pg_port" -U postgres whale_test
export TEST_DATABASE_URL=postgres://postgres:whale@127.0.0.1:$pg_port/whale_test

pnpm install --frozen-lockfile
pnpm run check
pnpm run smoke

cd signer
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
