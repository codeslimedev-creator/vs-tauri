#!/usr/bin/env bun
// Rustron CLI — Electron-Forge-style workflow, no Rust commands for app devs.
//
//   bunx rustron start            -> run your app (index.html + main.ts)
//   bunx rustron package          -> single-file executable (engine + bundle)
//   bunx rustron package --folder -> legacy folder layout (compat only)
//   bunx rustron make             -> single-file executable + zip/tar.gz
//
// The single-file executable is the engine binary with an appended
// `RSTAPv1` bundle (see crates/rustron/src/bundle.rs in the Rustron repo):
// every app file (main.ts, server.ts, index.html, CSS/JS/assets, the Bun
// binary and whole directories such as vscode-web/) lives INSIDE the .exe.
// At runtime the renderer is served from memory via rustron://app/ and only
// Bun + large dirs are extracted to a temp dir. Copy the one file anywhere
// and it runs — like Electron's portable build, with the OS webview instead
// of a bundled Chromium.
//
// It downloads (or builds) the rustron-app engine binary for your platform
// from GitHub Releases. Your project only needs package.json + index.html +
// main.ts — like Electron.
import {
  existsSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
  rmSync,
  cpSync,
  chmodSync,
} from "node:fs";
import { join, dirname, resolve, basename, relative } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = process.env.RUTRON_REPO ?? "codeslimedev-creator/Rustron";
const VERSION = process.env.RUTRON_VERSION ?? "v0.2.0";
const MAGIC = Buffer.from("RSTAPv1\0", "utf8");

type Pkg = {
  name: string;
  version: string;
  main?: string;
  description?: string;
  rustron?: {
    window?: { width?: number; height?: number; title?: string };
    // Extra dirs/files to embed+extract at runtime (default: server.ts +
    // vscode-web/ when present). Renderer files are always served from
    // memory; anything listed here is ALSO extracted to a real dir so Bun
    // can open() it (server.ts reads vscode-web/ from disk).
    extract?: string[];
  };
};

function loadPkg(dir: string): Pkg {
  const p = join(dir, "package.json");
  if (!existsSync(p)) {
    console.error(`No package.json in ${dir} — create your app like an Electron app (package.json + index.html + main.ts).`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(p, "utf8"));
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

  // 1b) Sibling Rustron checkout (monorepo-style dev).
  const sibling = resolve(dirname(new URL(import.meta.url).pathname), "..", "..", "rustron", "target", "release", exe);
  if (existsSync(sibling)) { mkdirSync(cacheDir, { recursive: true }); copyFileSync(sibling, exePath); return exePath; }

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
  try { chmodSync(exePath, 0o755); } catch {}
  return exePath;
}

function bunBinary(): string {
  // process.execPath is the bun binary when the CLI itself runs under Bun.
  return process.execPath && process.execPath.includes("bun") ? process.execPath : "bun";
}

/** Recursively collect files under `root`, as bundle-relative posix paths. */
function collectFiles(appDir: string, rel: string): string[] {
  const abs = join(appDir, rel);
  const st = statSync(abs);
  if (st.isFile()) return [rel.split("\\").join("/")];
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const childRel = `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...collectFiles(appDir, childRel));
    else if (entry.isFile()) out.push(childRel);
  }
  return out;
}

/** Assert a bundle-relative path cannot escape the extraction root. */
function assertSafeBundlePath(p: string) {
  const bad =
    !p ||
    p.startsWith("/") ||
    p.startsWith("\\") ||
    p.includes("\\") ||
    p.includes(":") ||
    p.includes("\0") ||
    p.split("/").some((s) => s === "" || s === "." || s === "..");
  if (bad) {
    console.error(`Unsafe bundle path (must be relative, posix separators, no ..): ${JSON.stringify(p)}`);
    process.exit(1);
  }
}

/**
 * Build the single-file executable: [engine bytes][payloads][manifest][footer]
 * Footer = MAGIC(8) + u64 manifest_len LE + u64 manifest_off LE.
 * Mirrors `append_bundle` in crates/rustron/src/bundle.rs exactly.
 */
function buildSingleFile(appDir: string, pkg: Pkg, engineExe: string, outExe: string) {
  const { bunExe } = platformAsset();
  const mainTs = pkg.main ?? "main.ts";
  for (const f of [mainTs, "index.html"]) {
    if (!existsSync(join(appDir, f))) { console.error(`Missing ${f} in ${appDir}`); process.exit(1); }
  }

  // --- gather payload files (bundle-relative posix path -> absolute src) ---
  const sources = new Map<string, string>();
  const add = (rel: string, abs: string) => { assertSafeBundlePath(rel); sources.set(rel, abs); };

  add(mainTs, join(appDir, mainTs));
  add("index.html", join(appDir, "index.html"));
  // Renderer assets: loose files next to index.html (css/js/img/...).
  for (const f of readdirSync(appDir)) {
    if (["node_modules", "out", ".git", "vscode-web", "vscode", "cli", "scripts"].includes(f)) continue;
    const src = join(appDir, f);
    if (statSync(src).isFile() && !["package.json", mainTs, "index.html"].includes(f)) add(f, src);
  }

  // Files Bun must open() from disk at runtime: server.ts + vscode-web/.
  const extract: string[] = [];
  const addExtract = (rel: string) => {
    const abs = join(appDir, rel);
    if (!existsSync(abs)) return false;
    for (const f of collectFiles(appDir, rel)) add(f, join(appDir, f));
    if (!extract.includes(rel)) extract.push(rel);
    return true;
  };
  addExtract("server.ts");
  if (existsSync(join(appDir, "vscode-web"))) addExtract("vscode-web");
  for (const rel of pkg.rustron?.extract ?? []) addExtract(rel);

  // Bun binary (embedded; extracted + chmod +x at startup).
  let bunFile: string | null = null;
  try {
    const bunSrc = bunBinary();
    if (existsSync(bunSrc)) {
      add(bunExe, bunSrc);
      bunFile = bunExe;
    } else {
      console.warn(`Warning: Bun binary not found at ${bunSrc}; embedded app will need Bun on PATH.`);
    }
  } catch {
    console.warn("Warning: could not embed Bun binary; app will need Bun on PATH.");
  }

  // --- lay out: engine, then payloads, then manifest, then footer ---
  const engineBytes = readFileSync(engineExe);
  const files: { path: string; offset: number; len: number }[] = [];
  const chunks: Buffer[] = [engineBytes];
  let offset = engineBytes.length;
  for (const [rel, abs] of sources) {
    const data = readFileSync(abs);
    files.push({ path: rel, offset, len: data.length });
    chunks.push(data);
    offset += data.length;
  }
  const manifest = {
    name: pkg.name,
    version: pkg.version,
    main: mainTs,
    window_title: pkg.rustron?.window?.title ?? pkg.name,
    window_width: pkg.rustron?.window?.width ?? 1024,
    window_height: pkg.rustron?.window?.height ?? 720,
    files,
    extract,
    bun_file: bunFile,
  };
  const manifestJson = Buffer.from(JSON.stringify(manifest), "utf8");
  const footer = Buffer.alloc(24);
  MAGIC.copy(footer, 0);
  footer.writeBigUInt64LE(BigInt(manifestJson.length), 8);
  footer.writeBigUInt64LE(BigInt(offset), 16);
  chunks.push(manifestJson, footer);

  mkdirSync(dirname(outExe), { recursive: true });
  writeFileSync(outExe, Buffer.concat(chunks));
  if (process.platform !== "win32") { try { chmodSync(outExe, 0o755); } catch {} }

  const totalFiles = files.length;
  console.log(`Single-file -> ${outExe} (${(offset / 1048576).toFixed(1)} MiB engine+payloads, ${totalFiles} files, extract=[${extract.join(", ")}], bun=${bunFile ?? "PATH"})`);
  return outExe;
}

/** Legacy folder layout (compat): engine + loose files, as before. */
function assembleFolder(appDir: string, pkg: Pkg, engineExe: string, outDir: string) {
  const { exe, bunExe } = platformAsset();
  mkdirSync(outDir, { recursive: true });
  copyFileSync(engineExe, join(outDir, exe));
  try { copyFileSync(bunBinary(), join(outDir, bunExe)); } catch { console.warn("Warning: could not copy Bun binary; app will need Bun on PATH."); }

  const mainTs = pkg.main ?? "main.ts";
  for (const f of [mainTs, "index.html"]) {
    const src = join(appDir, f);
    if (!existsSync(src)) { console.error(`Missing ${f} in ${appDir}`); process.exit(1); }
    copyFileSync(src, join(outDir, f));
  }
  for (const f of readdirSync(appDir)) {
    if (["node_modules", "out", ".git", "vscode-web"].includes(f)) continue;
    const src = join(appDir, f);
    if (statSync(src).isFile() && !["package.json", mainTs, "index.html"].includes(f)) {
      try { copyFileSync(src, join(outDir, f)); } catch {}
    }
  }
  const webSrc = join(appDir, "vscode-web");
  if (existsSync(join(webSrc, "out", "vs", "workbench", "workbench.web.main.internal.js"))) {
    const webDest = join(outDir, "vscode-web");
    console.log(`Copying vscode-web/ -> ${webDest} …`);
    rmSync(webDest, { recursive: true, force: true });
    cpSync(webSrc, webDest, { recursive: true });
  } else {
    console.warn("Warning: vscode-web build not found — packaged app will show the status page until `bun run build:web` runs.");
  }
  writeFileSync(join(outDir, "package.json"), JSON.stringify({ name: pkg.name, version: pkg.version, main: mainTs }, null, 2));
  console.log(`Packaged (folder) -> ${outDir}`);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "start";
  const folderMode = args.includes("--folder");
  const positional = args.slice(1).filter((a) => !a.startsWith("--"));
  const appDir = resolve(positional[0] ?? ".");
  const pkg = loadPkg(appDir);
  const cacheDir = join(appDir, "node_modules", ".rustron");
  const engine = await ensureEngine(cacheDir);
  const { exe } = platformAsset();

  if (cmd === "start") {
    // Electron-style: `bun run start` / `rustron start` — build the
    // single-file exe in staging and run it from there.
    const staging = join(cacheDir, "staging");
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const stagingExe = join(staging, exe);
    buildSingleFile(appDir, pkg, engine, stagingExe);
    console.log("Starting Rustron app (single-file: Rust engine + Bun main + embedded renderer)…");
    const r = spawnSync(stagingExe, [], { cwd: staging, stdio: "inherit" });
    process.exit(r.status ?? 0);
  }

  if (cmd === "package") {
    if (folderMode) {
      const outDir = join(appDir, "out", `${pkg.name}-${process.platform}-${process.arch}`);
      assembleFolder(appDir, pkg, engine, outDir);
      return;
    }
    const outDir = join(appDir, "out", `${pkg.name}-${process.platform}-${process.arch}`);
    mkdirSync(outDir, { recursive: true });
    // App-named executable: MyApp.exe / MyApp (single file to ship).
    const outExe = join(outDir, process.platform === "win32" ? `${pkg.name}.exe` : pkg.name);
    buildSingleFile(appDir, pkg, engine, outExe);
    return;
  }

  if (cmd === "make") {
    if (folderMode) {
      const outDir = join(appDir, "out", `${pkg.name}-${process.platform}-${process.arch}`);
      assembleFolder(appDir, pkg, engine, outDir);
      const archive = `${outDir}-${pkg.version}.${process.platform === "win32" ? "zip" : "tar.gz"}`;
      if (process.platform === "win32") sh("powershell", ["-Command", `Compress-Archive -Path '${outDir}/*' -DestinationPath '${archive}' -Force`]);
      else sh("tar", ["-czf", archive, "-C", dirname(outDir), basename(outDir)]);
      console.log(`Make -> ${archive}`);
      return;
    }
    // Default: ONE executable (plus a compressed copy for distribution).
    const outDir = join(appDir, "out", `${pkg.name}-${process.platform}-${process.arch}`);
    mkdirSync(outDir, { recursive: true });
    const outExe = join(outDir, process.platform === "win32" ? `${pkg.name}.exe` : pkg.name);
    buildSingleFile(appDir, pkg, engine, outExe);
    const archive = `${outDir}-${pkg.version}.${process.platform === "win32" ? "zip" : "tar.gz"}`;
    if (process.platform === "win32") sh("powershell", ["-Command", `Compress-Archive -Path '${outExe}' -DestinationPath '${archive}' -Force`]);
    else sh("tar", ["-czf", archive, "-C", outDir, basename(outExe)]);
    console.log(`Make -> ${outExe} (single file) + ${archive}`);
    return;
  }

  console.error("Usage: rustron <start|package|make> [appDir] [--folder]");
  process.exit(2);
}

main();
