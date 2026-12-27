#!/usr/bin/env bun
// Rustron CLI — Electron-Forge-style workflow, no Rust commands for app devs.
//
//   bunx rustron start     -> run your app (index.html + main.ts)
//   bunx rustron package   -> build ./out/<name>-<os>-<arch>/ ready to ship
//   bunx rustron make      -> package + zip/tar.gz installer-style artifact
//
// It downloads (or builds) the rustron-app engine binary for your platform
// from GitHub Releases, then assembles: engine + bun + your index.html/main.ts.
// Your project only needs package.json + index.html + main.ts — like Electron.
import { existsSync, mkdirSync, copyFileSync, writeFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { join, dirname, resolve, basename } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = process.env.RUTRON_REPO ?? "codeslimedev-creator/Rustron";
const VERSION = process.env.RUTRON_VERSION ?? "v0.1.0";

type Pkg = {
  name: string; version: string; main?: string; description?: string;
  rustron?: { window?: { width?: number; height?: number; title?: string } };
};

function loadPkg(dir: string): Pkg {
  const p = join(dir, "package.json");
  if (!existsSync(p)) {
    console.error(`No package.json in ${dir} — create your app like an Electron app (package.json + index.html + main.ts).`);
    process.exit(1);
  }
  return JSON.parse(require("node:fs").readFileSync(p, "utf8"));
}

function platformAsset(): { file: string; exe: string; bunExe: string } {
  if (process.platform === "win32") return { file: "rustron-app-windows-x64.zip", exe: "rustron-app.exe", bunExe: "bun.exe" };
  if (process.platform === "darwin") return { file: "rustron-app-macos.tar.gz", exe: "rustron-app", bunExe: "bun" };
  return { file: "rustron-app-linux-x64.tar.gz", exe: "rustron-app", bunExe: "bun" };
}

function sh(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) { console.error(`Failed: ${cmd} ${args.join(" ")}`); process.exit(r.status ?? 1); }
}

async function ensureEngine(cacheDir: string): Promise<string> {
  const { file, exe } = platformAsset();
  const exePath = join(cacheDir, exe);
  if (existsSync(exePath)) return exePath;

  // 1) Local workspace build next to this CLI (dev dogfooding).
  const local = resolve(dirname(new URL(import.meta.url).pathname), "..", "target", "release", exe);
  if (existsSync(local)) { mkdirSync(cacheDir, { recursive: true }); copyFileSync(local, exePath); return exePath; }

  // 2) Download from GitHub Releases.
  const url = `https://github.com/${REPO}/releases/download/${VERSION}/${file}`;
  console.log(`Downloading Rustron engine ${VERSION} (${file})…`);
  mkdirSync(cacheDir, { recursive: true });
  const archive = join(cacheDir, file);
  const dl = spawnSync("curl", ["-fsSL", "-o", archive, url], { stdio: "inherit" });
  if (dl.status !== 0) {
    console.error(`Download failed: ${url}\nIs Bun installed? curl -fsSL https://bun.sh/install | bash`);
    process.exit(1);
  }
  if (file.endsWith(".tar.gz")) sh("tar", ["-xzf", archive, "-C", cacheDir]);
  else sh("powershell", ["-Command", `Expand-Archive -Force '${archive}' '${cacheDir}'`]);
  if (!existsSync(exePath)) { console.error(`Engine binary not found after extract: ${exePath}`); process.exit(1); }
  try { require("node:fs").chmodSync(exePath, 0o755); } catch {}
  return exePath;
}

function bunBinary(): string {
  const cand = process.execPath.includes("bun") ? process.execPath : "bun";
  return cand;
}

function assemble(appDir: string, pkg: Pkg, engineExe: string, outDir: string) {
  const { exe, bunExe } = platformAsset();
  mkdirSync(outDir, { recursive: true });
  copyFileSync(engineExe, join(outDir, exe));
  // Bundle Bun so end users need nothing installed.
  try { copyFileSync(bunBinary(), join(outDir, bunExe)); } catch { console.warn("Warning: could not copy Bun binary; app will need Bun on PATH."); }

  const mainTs = pkg.main ?? "main.ts";
  for (const f of [mainTs, "index.html"]) {
    const src = join(appDir, f);
    if (!existsSync(src)) { console.error(`Missing ${f} in ${appDir}`); process.exit(1); }
    copyFileSync(src, join(outDir, f));
  }
  // Copy extra renderer assets (css/js/img) next to index.html, like Electron apps expect.
  for (const f of readdirSync(appDir)) {
    if (["node_modules", "out", ".git", "vscode-web"].includes(f)) continue;
    const src = join(appDir, f);
    if (statSync(src).isFile() && !["package.json", mainTs, "index.html"].includes(f)) {
      try { copyFileSync(src, join(outDir, f)); } catch {}
    }
  }
  // vs-tauri: ship the compiled VS Code web workbench next to the engine so
  // server.ts (Bun) can serve it from the packaged app. Skipped gracefully
  // when the web build has not been generated yet.
  const webSrc = join(appDir, "vscode-web");
  if (existsSync(join(webSrc, "out", "vs", "code", "browser", "workbench", "workbench.js"))) {
    const webDest = join(outDir, "vscode-web");
    console.log(`Copying vscode-web/ -> ${webDest} …`);
    const r = spawnSync("cp", ["-R", webSrc, webDest], { stdio: "inherit" });
    if (r.status !== 0) { console.error("Failed copying vscode-web/ into the package"); process.exit(r.status ?? 1); }
  } else {
    console.warn("Warning: vscode-web build not found — packaged app will show the status page until `bun run build:web` runs.");
  }
  writeFileSync(join(outDir, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, main: mainTs }, null, 2));
  console.log(`Packaged -> ${outDir}`);
}

async function main() {
  const cmd = process.argv[2] ?? "start";
  const appDir = resolve(process.argv[3] ?? ".");
  const pkg = loadPkg(appDir);
  const cacheDir = join(appDir, "node_modules", ".rustron");
  const engine = await ensureEngine(cacheDir);

  if (cmd === "start") {
    // Electron-style: `bun run start` / `rustron start`
    const staging = join(cacheDir, "staging");
    rmSync(staging, { recursive: true, force: true });
    assemble(appDir, pkg, engine, staging);
    console.log("Starting Rustron app (Rust engine + Bun main + HTML renderer)…");
    const r = spawnSync(join(staging, platformAsset().exe), [], { cwd: staging, stdio: "inherit" });
    process.exit(r.status ?? 0);
  }

  if (cmd === "package") {
    const outDir = join(appDir, "out", `${pkg.name}-${process.platform}-${process.arch}`);
    assemble(appDir, pkg, engine, outDir);
    return;
  }

  if (cmd === "make") {
    const outDir = join(appDir, "out", `${pkg.name}-${process.platform}-${process.arch}`);
    assemble(appDir, pkg, engine, outDir);
    const archive = `${outDir}-${pkg.version}.${process.platform === "win32" ? "zip" : "tar.gz"}`;
    if (process.platform === "win32") sh("powershell", ["-Command", `Compress-Archive -Path '${outDir}/*' -DestinationPath '${archive}' -Force`]);
    else sh("tar", ["-czf", archive, "-C", dirname(outDir), basename(outDir)]);
    console.log(`Make -> ${archive}`);
    return;
  }

  console.error("Usage: rustron <start|package|make> [appDir]");
  process.exit(2);
}

main();
