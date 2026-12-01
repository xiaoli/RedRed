#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
    echo "请先安装 Node.js 22.12 或以上版本及 npm。" >&2
    exit 1
fi

if ! command -v cargo >/dev/null; then
    echo "请先安装 Rust 1.90 或以上版本。环境要求见 RUN_LOCALLY.md。" >&2
    exit 1
fi

npm ci
echo "按 RUN_LOCALLY.md 启动 Elixir 后台和桌面开发版。"
