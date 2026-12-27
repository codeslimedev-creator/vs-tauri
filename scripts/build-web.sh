#!/usr/bin/env bash
# Build the VS Code OSS *web* workbench from the vendored tree in ./vscode
# (full microsoft/vscode 1.152.0 source committed in this repo) and stage
# the packaged output into ./vscode-web so Rustron can serve it.
#
# No external clone: the source IS ./vscode. Gulp writes the packaged web
# build to BUILD_ROOT/vscode-web where BUILD_ROOT = dirname(REPO_ROOT)
# (vscode/build/gulpfile.vscode.web.ts:21-22,34). With the tree vendored
# at ./vscode, REPO_ROOT = <root>/vscode and BUILD_ROOT = <root>, so the
# output lands DIRECTLY in ./vscode-web next to server.ts — no copy step,
# no hunting for the right folder. One known location.
#
# Requirements (upstream): Node 24.23.0+ x64 (same major as .nvmrc),
# pnpm 12 (packageManager), then: pnpm install && pnpm run gulp vscode-web
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/vscode"
if [ ! -d "$SRC/src" ]; then
  echo "ERROR: no se encontró el árbol de VS Code en $SRC" >&2
  echo "Debe venir vendorizado en el repo (carpeta vscode/)." >&2
  exit 1
fi

echo "==> VS Code source (vendorizado): $SRC"
echo "==> Node: $(node --version 2>/dev/null || echo MISSING) ($(uname -m))"
case "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" in
  24) ;;
  *) echo "ERROR: VS Code 1.152 exige Node 24.23+ (mismo major que .nvmrc). Instala Node 24 x64 y reintenta." >&2; exit 1 ;;
esac

cd "$SRC"
if [ ! -d node_modules ]; then
  echo "==> pnpm install (workspace)…"
  pnpm install
fi

echo "==> gulp vscode-web (compila cliente web + extensiones web)…"
pnpm run gulp vscode-web

BUILT="$ROOT/vscode-web"
# The 'web' bundle target ships workbench.web.main.internal.js (embedder
# API), not the browser shell; the shell (workbench.js) belongs to the
# 'server-web' target. Detect the real packaged entry, list what exists
# on failure, and accept either layout.
if [ ! -f "$BUILT/out/vs/workbench/workbench.web.main.internal.js" ] && [ ! -f "$BUILT/out/vs/code/browser/workbench/workbench.js" ]; then
  echo "ERROR: no apareció el bundle web en $BUILT/out/:" >&2
  find "$BUILT/out" -maxdepth 4 -name '*.js' 2>/dev/null | head -30 >&2
  exit 1
fi

echo "OK: $ROOT/vscode-web ($(du -sh "$ROOT/vscode-web" | cut -f1))"
echo "Siguiente paso: bun run package   # empaqueta Rustron + Bun + esta app"
