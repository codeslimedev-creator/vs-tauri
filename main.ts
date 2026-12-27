// vs-tauri main process — runs on Bun (instead of Node.js / Electron).
// Rust (Rustron engine) forwards ipcRenderer.invoke/send here over NDJSON.
//
// WSL bridge: the official ms-vscode-remote.remote-wsl extension is
// proprietary and is NOT in the VS Code OSS tree, and this app must run
// without Electron's node APIs. So WSL support lives here, in Bun:
//   wsl:list    -> distros via `wsl.exe -l -q` (Windows host required)
//   wsl:status  -> default distro + version + ready flag
//   wsl:exec    -> run a command inside a distro: wsl -d <d> -- bash -lc <cmd>
//   ext:list-bundled -> OSS extensions shipped in vscode-web/extensions/
//   ext:install-remote -> install a .vsix into the distro's ~/.vscode-server
//                         extensions dir (does NOT bundle Microsoft binaries)
//
// Startup: Rustron only spawns this file (`bun run main.ts`). Nothing
// starts server.ts automatically, so this main process must launch it as
// a child (using the bun/bun.exe shipped next to rustron-app) and wait
// for http://127.0.0.1:49152/api/status before index.html can load the
// workbench iframe. Without this, the packaged zip contains VS Code but
// the app window only shows the fallback page.
import { createInterface } from "node:readline";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

type Handler = (args: any[]) => any;
const handlers = new Map<string, Handler>();
const listeners = new Map<string, ((...a: any[]) => void)[]>();

function handle(channel: string, fn: Handler) { handlers.set(channel, fn); }
function on(channel: string, fn: (...a: any[]) => void) {
  if (!listeners.has(channel)) listeners.set(channel, []);
  listeners.get(channel)!.push(fn);
}
function send(channel: string, payload: any) {
  console.log(JSON.stringify({ channel, payload }));
}

const ROOT = resolve(import.meta.dir);
const WEB_DIR = join(ROOT, "vscode-web");
const EXT_DIR = join(WEB_DIR, "extensions");
const IS_WIN = process.platform === "win32";
const WEB_PORT = Number(process.env.PORT ?? 49152);
const WEB_HOST = process.env.HOST ?? "127.0.0.1";
const SERVER_URL = `http://${WEB_HOST}:${WEB_PORT}`;

let webServer: ChildProcess | null = null;
let webServerReady: Promise<boolean> | null = null;

function bundledBun(): string {
  const name = IS_WIN ? "bun.exe" : "bun";
  const local = join(ROOT, name);
  return existsSync(local) ? local : name;
}

async function webServerResponds(): Promise<boolean> {
  try {
    const r = await fetch(`${SERVER_URL}/api/status`, { signal: AbortSignal.timeout(800) });
    return r.ok;
  } catch {
    return false;
  }
}

function startWebServer(): Promise<boolean> {
  if (webServerReady) return webServerReady;
  webServerReady = (async () => {
    if (await webServerResponds()) return true;
    const serverTs = join(ROOT, "server.ts");
    if (!existsSync(serverTs)) {
      console.log(JSON.stringify({ log: `vs-tauri: server.ts no encontrado en ${ROOT}; se sirve la página de estado` }));
      return false;
    }
    const bun = bundledBun();
    console.log(JSON.stringify({ log: `vs-tauri: arrancando server.ts con ${bun} en ${SERVER_URL}` }));
    webServer = spawn(bun, [serverTs], {
      cwd: ROOT,
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, PORT: String(WEB_PORT), HOST: WEB_HOST },
    });
    webServer.on("error", (e) => {
      console.log(JSON.stringify({ log: `vs-tauri: no se pudo arrancar server.ts: ${String(e)}` }));
    });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (await webServerResponds()) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    console.log(JSON.stringify({ log: `vs-tauri: server.ts no respondió en ${SERVER_URL} tras 15s` }));
    return false;
  })();
  return webServerReady;
}

function stopWebServer() {
  if (webServer && !webServer.killed) {
    try { webServer.kill(); } catch {}
  }
  webServer = null;
}

process.on("exit", stopWebServer);
process.on("SIGINT", () => { stopWebServer(); process.exit(0); });
process.on("SIGTERM", () => { stopWebServer(); process.exit(0); });

function run(cmd: string, args: string[], timeoutMs = 30_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { shell: IS_WIN });
    let stdout = "", stderr = "";
    const t = setTimeout(() => { p.kill(); rej(new Error(`timeout: ${cmd} ${args.join(" ")}`)); }, timeoutMs);
    p.stdout?.on("data", (d) => (stdout += d));
    p.stderr?.on("data", (d) => (stderr += d));
    p.on("error", (e) => { clearTimeout(t); rej(e); });
    p.on("close", (code) => { clearTimeout(t); res({ code: code ?? -1, stdout, stderr }); });
  });
}

function wslAvailable(): boolean {
  return IS_WIN; // wsl.exe only exists on a Windows host; Linux/macOS hosts report false honestly.
}

function listBundled(): string[] {
  if (!existsSync(EXT_DIR)) return [];
  return readdirSync(EXT_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

// ---- app handlers (same shape as Electron ipcMain.handle) ----
handle("ping", (args) => ({ pong: args[0] ?? null, runtime: "bun " + process.versions.bun }));
handle("app:info", () => ({
  name: "vs-tauri",
  engine: "rustron: rust + tao + wry (system webview, no Chromium)",
  mainProcess: "bun " + (process.versions.bun ?? "?"),
  platform: process.platform,
  webBuildPresent: existsSync(join(WEB_DIR, "out", "vs", "workbench", "workbench.web.main.internal.js")),
  bundledExtensions: listBundled().length,
}));
handle("ext:list-bundled", () => listBundled());
handle("web:start", async () => ({ ready: await startWebServer(), url: SERVER_URL }));
handle("web:status", async () => ({ ready: await webServerResponds(), url: SERVER_URL }));

handle("wsl:status", async () => {
  if (!wslAvailable()) {
    return { available: false, reason: `wsl.exe requiere un host Windows (plataforma actual: ${process.platform})`, distros: [] };
  }
  const [list, ver] = await Promise.all([
    run("wsl.exe", ["-l", "-q"]),
    run("wsl.exe", ["--version"]),
  ]);
  const distros = list.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return { available: list.code === 0, version: ver.stdout.trim(), distros, defaultDistro: distros[0] ?? null };
});

handle("wsl:list", async () => {
  if (!wslAvailable()) return { available: false, distros: [] };
  const r = await run("wsl.exe", ["-l", "-v"]);
  return { available: r.code === 0, raw: r.stdout.trim(), stderr: r.stderr.trim() };
});

// wsl:exec(distro, command) — command runs via bash -lc inside the distro.
handle("wsl:exec", async (args) => {
  const [distro, command] = args;
  if (!wslAvailable()) throw new Error("WSL no disponible: se requiere host Windows con wsl.exe");
  if (!distro || !command) throw new Error("Uso: wsl:exec(distro, comando)");
  const r = await run("wsl.exe", ["-d", String(distro), "--", "bash", "-lc", String(command)]);
  return { code: r.code, stdout: r.stdout, stderr: r.stderr };
});

// ext:install-remote(vsixPath, distro?) — copies a user-supplied .vsix into
// the distro and unpacks it under ~/.vscode-server/extensions. vs-tauri does
// not ship Microsoft's proprietary remote-wsl binaries; the user provides
// any .vsix they are licensed to use.
handle("ext:install-remote", async (args) => {
  const [vsixPath, distro] = args;
  if (!wslAvailable()) throw new Error("WSL no disponible: se requiere host Windows con wsl.exe");
  if (!vsixPath || !existsSync(String(vsixPath))) throw new Error(`.vsix no encontrado: ${vsixPath}`);
  const d = distro ? String(distro) : undefined;
  const name = String(vsixPath).split(/[\\/]/).pop()!.replace(/\.vsix$/i, "");
  const remoteDir = `~/.vscode-server/extensions/${name}`;
  const winPath = String(vsixPath).replace(/\\/g, "/");
  const cmd = `mkdir -p ~/.vscode-server/extensions && unzip -o "${winPath}" -d "${remoteDir}" >/dev/null 2>&1 || python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "${winPath}" "${remoteDir}"`;
  const r = d
    ? await run("wsl.exe", ["-d", d, "--", "bash", "-lc", cmd])
    : await run("wsl.exe", ["--", "bash", "-lc", cmd]);
  return { installed: r.code === 0, extension: name, distro: d ?? "(default)", remoteDir, stderr: r.stderr.trim() };
});

on("renderer:ready", () => {
  void startWebServer();
  send("saludo", { desde: "bun main process (vs-tauri)", wsl: wslAvailable() ? "windows host" : `no disponible en ${process.platform}` });
});

// Arranca el servidor del workbench nada más abrir el proceso principal.
// index.html hace probe() contra /api/status; si el servidor aún no está,
// reintenta al pulsar recargar o al invocar web:start.
void startWebServer();

// ---- NDJSON bridge (do not edit unless you change crates/rustron/src/bun.rs) ----
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg: any;
  try { msg = JSON.parse(line); } catch { return; }
  const { channel, payload, id } = msg;
  const args = Array.isArray(payload) ? payload : [payload];
  const fn = handlers.get(channel);
  if (fn && id != null) {
    try {
      const result = await fn(args);
      console.log(JSON.stringify({ id, payload: result ?? null }));
    } catch (e: any) {
      console.log(JSON.stringify({ id, error: String(e?.message ?? e) }));
    }
    return;
  }
  for (const l of listeners.get(channel) ?? []) l(...args);
});
