#!/bin/sh
# What signoff runs on the Rust: the format, the lints, the tests and the browser build.
set -eu
cd "$(dirname "$0")"
if ! command -v cargo >/dev/null; then
  echo 'the assayer needs Rust: npm run pipeline -- doctor' >&2
  exit 2
fi
cargo fmt --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build -p sfh-measure --target wasm32-unknown-unknown --locked
