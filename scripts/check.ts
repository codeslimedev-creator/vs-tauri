// bun run check — honest status of vs-tauri: what is present, what is missing,
// and what the next command is. No fake "compiled!" claims.
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const WEB = join(ROOT, "vscode-web");
const wbJs = join(WEB, "out", "vs", "code", "browser", "workbench", "workbench.js");
const extDir = join(WEB, "extensions");
const exts = existsSync(extDir)
  ? readdirSync(extDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  : [];

console.log("vs-tauri check");
console.log(`  bun:              ${process.versions.bun ?? "?"}`);
console.log(`  node (host):      ${process.version} ${process.arch} (VS Code build exige Node 24.23 x64)`);
console.log(`  web build:        ${existsSync(wbJs) ? "PRESENTE" : "AUSENTE -> bun run build:web"}`);
console.log(`  extensiones OSS:  ${exts.length} en vscode-web/extensions/`);
console.log(`  motor Rustron:    busca engine en node_modules/.rustron o target/release (cli/rustron.ts)`);
console.log(`  plataforma:       ${process.platform} — WSL (wsl.exe) solo en host Windows`);
if (exts.length) console.log(`  primeras:         ${exts.slice(0, 12).join(", ")}${exts.length > 12 ? ", …" : ""}`);
