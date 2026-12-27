// vs-tauri server — Bun HTTP server for the VS Code OSS web workbench.
//
// Serves the `vscode-web` build output (scripts/build-web.sh) under
// /static — same layout as upstream WebClientServer (STATIC_PATH=/static,
// WORKBENCH_WEB_BASE_URL=<base>/static) — and renders workbench.html with
// the exact placeholders VS Code expects:
//   {{WORKBENCH_SCRIPT_NONCE}}, {{WORKBENCH_WEB_BASE_URL}},
//   {{WORKBENCH_WEB_CONFIGURATION}}, {{WORKBENCH_NLS_URL}},
//   {{WORKBENCH_NLS_FALLBACK_URL}}, {{WORKBENCH_AUTH_SESSION}}
// (see src/vs/server/node/webClientServer.ts in vscode 1.152.0).
// The 'web' bundle ships workbench.web.main.internal.js (embedder API);
// the browser shell workbench.js only exists in the 'server-web' target,
// so this server rewrites the shell script tag to the internal bundle
// when the shell is absent.
//
// Without a vscode-web build present it serves a status page explaining
// what is missing — never a fake editor.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, extname, resolve } from "node:path";

const ROOT = resolve(import.meta.dir);
const WEB_DIR = join(ROOT, "vscode-web");
const EXT_DIR = join(WEB_DIR, "extensions");
const PORT = Number(process.env.PORT ?? 49152);
const HOST = process.env.HOST ?? "127.0.0.1";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

function listBundledExtensions(): string[] {
  if (!existsSync(EXT_DIR)) return [];
  return readdirSync(EXT_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

function workbenchConfig(url: URL): object {
  // Mirrors upstream workbenchWebConfiguration (webClientServer.ts):
  // remoteAuthority + serverBasePath + callbackRoute + folder/workspace.
  // folder/workspace arrive via ?folder= / ?workspace= query params, same
  // as upstream WorkspaceProvider. WSL itself is handled by the Bun bridge
  // in main.ts (wsl:* channels) — see README "WSL" section.
  const folder = url.searchParams.get("folder");
  const workspace = url.searchParams.get("workspace");
  const config: Record<string, unknown> = {
    remoteAuthority: `vs-tauri:${HOST}:${PORT}`,
    serverBasePath: "",
    callbackRoute: "/callback",
    windowIndicator: { label: "$(remote)", tooltip: "VS Tauri — Code OSS en Rustron" },
  };
  if (folder) config.folderUri = { scheme: "file", path: folder };
  if (workspace) config.workspaceUri = { scheme: "file", path: workspace };
  return config;
}

function renderWorkbenchHtml(template: string, baseUrl: string, config: object): string {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64").replace(/[^A-Za-z0-9]/g, "");
  const escaped = JSON.stringify(config).replace(/"/g, "&quot;");
  return template
    .replaceAll("{{WORKBENCH_SCRIPT_NONCE}}", nonce)
    .replaceAll("{{WORKBENCH_WEB_BASE_URL}}", baseUrl)
    .replaceAll("{{WORKBENCH_WEB_CONFIGURATION}}", escaped)
    .replaceAll("{{WORKBENCH_AUTH_SESSION}}", "")
    .replaceAll("{{WORKBENCH_NLS_FALLBACK_URL}}", `${baseUrl}/out/nls.messages.js`)
    .replaceAll("{{WORKBENCH_NLS_URL}}", "");
}

function statusPage(): string {
  const exts = listBundledExtensions();
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>VS Tauri — sin build web todavía</title>
<style>body{font-family:system-ui,sans-serif;padding:2rem;max-width:820px;line-height:1.5}
code{background:#eee;padding:.1rem .35rem;border-radius:4px}pre{background:#111;color:#eee;padding:1rem;border-radius:8px;overflow:auto}
.warn{background:#fff3cd;border:1px solid #e6c200;padding:1rem;border-radius:8px}</style></head>
<body><h1>VS Tauri</h1>
<p>Motor Rustron (Rust + webview del sistema) · Proceso principal en Bun · Workbench <b>VS Code OSS web</b>.</p>
<div class="warn"><b>Build web no presente.</b> No se encontró <code>vscode-web/out/vs/code/browser/workbench/workbench.js</code>.
Genera el artefacto con <code>bun run build:web</code> (requiere Node 24.23 x64, ver README) y reinicia.</div>
<h2>Extensiones OSS empaquetadas</h2><p>${exts.length} carpetas en <code>vscode-web/extensions/</code></p>
<pre>${exts.slice(0, 40).join("\n")}${exts.length > 40 ? "\n…" : ""}</pre>
<h2>Puente WSL (proceso principal Bun)</h2>
<p>Canales IPC: <code>wsl:list</code>, <code>wsl:status</code>, <code>wsl:exec</code>, <code>ext:list-bundled</code>, <code>ext:install-remote</code>.
La extensión oficial <code>ms-vscode-remote.remote-wsl</code> es propietaria y no está en el repo OSS; vs-tauri no la redistribuye.</p>
</body></html>`;
}

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const baseUrl = `http://${HOST}:${PORT}/static`;

  if (url.pathname === "/api/status") {
    const wb = join(WEB_DIR, "out", "vs", "workbench", "workbench.web.main.internal.js");
    const shell = join(WEB_DIR, "out", "vs", "code", "browser", "workbench", "workbench.js");
    return Response.json({
      app: "vs-tauri",
      engine: "rustron (tao + wry system webview)",
      mainProcess: "bun",
      webBuildPresent: existsSync(wb) || existsSync(shell),
      bundle: existsSync(wb) ? "workbench.web.main.internal.js" : existsSync(shell) ? "workbench.js (server-web shell)" : null,
      bundledExtensions: listBundledExtensions(),
      port: PORT,
    });
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    const tplPath = join(WEB_DIR, "out", "vs", "code", "browser", "workbench", "workbench.html");
    if (existsSync(tplPath)) {
      let html = renderWorkbenchHtml(readFileSync(tplPath, "utf8"), baseUrl, workbenchConfig(url));
      // 'web' target has no browser shell: point the module script at the
      // embedder bundle instead of the missing shell file.
      const shellPath = join(WEB_DIR, "out", "vs", "code", "browser", "workbench", "workbench.js");
      if (!existsSync(shellPath)) {
        html = html.replace("/out/vs/code/browser/workbench/workbench.js", "/out/vs/workbench/workbench.web.main.internal.js");
      }
      return new Response(html, { headers: { "content-type": MIME[".html"] } });
    }
    return new Response(statusPage(), { headers: { "content-type": MIME[".html"] } });
  }

  // Static files from vscode-web/ under /static (out/, extensions/, ...)
  const staticRel = url.pathname.startsWith("/static/") ? url.pathname.slice("/static".length) : url.pathname;
  const filePath = resolve(join(WEB_DIR, "." + staticRel));
  if (!filePath.startsWith(WEB_DIR) || !existsSync(filePath)) {
    return new Response("Not found", { status: 404 });
  }
  const mime = MIME[extname(filePath)] ?? "application/octet-stream";
  return new Response(Bun.file(filePath), { headers: { "content-type": mime } });
}

export const server = Bun.serve({ hostname: HOST, port: PORT, fetch: handle });
console.log(`vs-tauri web server http://${HOST}:${server.port} (webBuild=${existsSync(join(WEB_DIR, "out"))})`);
