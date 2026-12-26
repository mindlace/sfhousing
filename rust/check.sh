#!/bin/sh
# What signoff runs on the Rust: the format, the lints, the tests and the browser build.
set -eu
cd "$(dirname "$0")"
cargo fmt --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build -p sfh-measure --target wasm32-unknown-unknown --locked
