#!/usr/bin/env bash
# Build the VS Code OSS *web* workbench (vscode-web) and stage it into
# ./vscode-web so Rustron can serve it via server.ts.
#
# Upstream requirements (verified against vscode 1.152.0):
#   - Node 24.23.0+ (same major as .nvmrc) on x64 — `pnpm run preinstall`
#     refuses Node 22 and arm64 mismatches.
#   - pnpm workspace install, then: pnpm run gulp vscode-web
# Output: <clone>/vscode-web/{out,extensions,...} — in vscode 1.152 the
# gulpfile writes BUILD_ROOT = parent of REPO_ROOT, where REPO_ROOT =
# dirname(import.meta.dirname) = <clone>/build, so BUILD_ROOT = <clone>
# (build/gulpfile.vscode.web.ts:21-22,34). The packaged layout renames
# out-vscode-web/** to out/** and drops .build/web/extensions to
# extensions/ (gulpfile.vscode.web.ts:37-40).
#
# Usage:
#   VSCODE_SRC=/path/to/vscode bun run build:web
# Defaults to /home/ubuntu/vs-code-src or ./vs-code-src if present.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${VSCODE_SRC:-}"
if [ -z "$SRC" ]; then
  for cand in "$ROOT/vs-code-src" "/home/ubuntu/vs-code-src" "$HOME/vs-code-src"; do
    if [ -d "$cand/src" ]; then SRC="$cand"; break; fi
  done
fi
if [ -z "$SRC" ]; then
  echo "No se encontró el clon de VS Code. Clónalo y exporta VSCODE_SRC=/ruta" >&2
  echo "  git clone --depth 1 https://github.com/microsoft/vscode vs-code-src" >&2
  exit 1
fi

echo "==> VS Code source: $SRC"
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

BUILT="$SRC/vscode-web"
# The 'web' bundle target ships workbench.web.main.internal.js (embedder
# API), not the browser shell; the shell (workbench.js) belongs to the
# 'server-web' target. Detect the real packaged entry, list what exists
# on failure, and accept either layout.
if [ ! -f "$BUILT/out/vs/workbench/workbench.web.main.internal.js" ] && [ ! -f "$BUILT/out/vs/code/browser/workbench/workbench.js" ]; then
  echo "ERROR: no apareció el bundle web en $BUILT/out/:" >&2
  find "$BUILT/out" -maxdepth 4 -name '*.js' 2>/dev/null | head -30 >&2
  exit 1
fi

echo "==> Copiando a $ROOT/vscode-web …"
rm -rf "$ROOT/vscode-web"
cp -R "$BUILT" "$ROOT/vscode-web"
echo "OK: $ROOT/vscode-web ($(du -sh "$ROOT/vscode-web" | cut -f1))"
echo "Siguiente paso: bun run package   # empaqueta Rustron + Bun + esta app"
