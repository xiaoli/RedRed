#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../backend"

if ! command -v mix >/dev/null || ! command -v erl >/dev/null; then
    echo "Install Elixir and Erlang/OTP before bundling RedRed for macOS. See RUN_LOCALLY.md." >&2
    exit 1
fi

case "${TAURI_ENV_TARGET_TRIPLE:-}" in
    aarch64-apple-darwin) architecture=arm64 ;;
    x86_64-apple-darwin) architecture=x86_64 ;;
    "") architecture="$(uname -m)" ;;
    *)
        echo "Build the macOS app for a single architecture with a matching Erlang/OTP." >&2
        exit 1
        ;;
esac

mkdir -p _build
staging="$(mktemp -d "$PWD/_build/redred-macos.XXXXXX")"
trap 'rm -rf -- "$staging"' EXIT

export MIX_ENV=prod
mix deps.get --only prod --check-locked
mix release --path "$staging/redred"

while IFS= read -r -d '' binary; do
    if [[ "$(file -b "$binary")" != Mach-O* ]]; then
        continue
    fi
    if ! lipo -verify_arch "$architecture" "$binary"; then
        echo "The bundled Erlang/OTP must match the desktop architecture ($architecture)." >&2
        exit 1
    fi
    libraries="$(otool -L "$binary")"
    if awk '/^[[:space:]]/ && $1 !~ /^\/usr\/lib\// && $1 !~ /^\/System\/Library\// { found = 1 } END { exit !found }' <<< "$libraries"; then
        echo "Erlang/OTP links to a non-system library in ${binary#"$staging/redred/"}." >&2
        echo "Use a self-contained Erlang/OTP build to bundle RedRed. See RUN_LOCALLY.md." >&2
        exit 1
    fi
done < <(find "$staging/redred" -type f \( -perm -0100 -o -name '*.so' -o -name '*.dylib' \) -print0)

rm -rf -- _build/redred-macos
mv "$staging/redred" _build/redred-macos
