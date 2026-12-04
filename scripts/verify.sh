#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

pnpm install --frozen-lockfile
pnpm run check

cd signer
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
