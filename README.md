# vs-tauri

**Todo Visual Studio Code compilado con Rustron.** El workbench web completo de VS Code OSS (`microsoft/vscode`, v1.152.0) empaquetado dentro de una app **Rustron**: motor Rust (`tao` + `wry`, webview del sistema — WebView2 / WKWebView / WebKitGTK, **sin Chromium, sin Electron**) con proceso principal en **Bun** en vez de Node. El workflow de desarrollo es el de Electron, sin comandos Rust para la app:

```bash
bun run start      # desarrolla: Rustron + Bun main + renderer HTML
bun run package    # empaqueta ./out/vs-tauri-<os>-<arch>/
bun run make       # package + .tar.gz / .zip
```

## Compilación en la nube (GitHub Actions)

El workflow `.github/workflows/build.yml` hace exactamente eso en cada push a `main` (y en tags `v*`):

1. Clona **VS Code completo** (`microsoft/vscode`, ref configurable con `vars.VSCODE_REF`).
2. Lo compila con Node 24.23 x64 + pnpm 12: `pnpm run gulp vscode-web` → carpeta `vscode-web/` con el workbench y sus extensiones.
3. Empaqueta con Rustron: `bun run make` (motor Rustron v0.1.0 desde Releases + Bun + tu `main.ts`/`index.html` + `vscode-web/`).
4. Publica artefactos descargables: `vs-tauri-<os>-<arch>` y `vscode-web-<os>-<arch>` para Linux, Windows y macOS.

## Compilación local

```bash
git clone --depth 1 https://github.com/microsoft/vscode vs-code-src   # Node 24.23 x64 + pnpm
VSCODE_SRC=$PWD/vs-code-src bun run build:web
bun run serve:web    # http://127.0.0.1:49152/
bun run start        # app Rustron
bun run make         # paquete final
```

`server.ts` (Bun) sirve `vscode-web/` y rellena los placeholders reales del `workbench.html` upstream (`WORKBENCH_WEB_CONFIGURATION`, `WORKBENCH_WEB_BASE_URL`, nonce, NLS), respetando `?folder=` / `?workspace=`. Si falta el build web, muestra una página de estado honesta en vez de un editor falso.

## Extensiones

Las extensiones **OSS** de VS Code (git, typescript-language-features, docker, temas, emmet… — 96 con `package.json`) viajan en `vscode-web/extensions/` tras la compilación.

## WSL

La extensión oficial `ms-vscode-remote.remote-wsl` es **propietaria de Microsoft, no está en el repo OSS** y este repo no la redistribuye. El proceso principal Bun (`main.ts`) expone el puente WSL por IPC estilo Electron:

| Canal IPC | Qué hace |
|---|---|
| `wsl:list` | `wsl.exe -l -v` (requiere host Windows) |
| `wsl:status` | versión + distro por defecto |
| `wsl:exec(distro, comando)` | `wsl -d <distro> -- bash -lc <comando>` |
| `ext:list-bundled` | extensiones OSS empaquetadas |
| `ext:install-remote(vsix, distro?)` | descomprime un `.vsix` aportado por el usuario en `~/.vscode-server/extensions/` de la distro |

En Linux/macOS responden `{ available: false, … }` sin inventar soporte.

## Honestidad técnica

Esto no es el binario de escritorio de VS Code recompilado sobre APIs Electron: VS Code desktop exige el runtime Electron (`src/vs/code/electron-main`), que Rustron no implementa. El camino real y soportado es el **build web oficial** de VS Code OSS servido dentro de la ventana Rustron. WSL real solo se verifica en un host Windows con `wsl.exe`.

## Licencias

VS Code OSS: MIT (Microsoft); el artefacto `vscode-web` conserva sus licencias y avisos. Rustron: MIT. Las extensiones propietarias de Microsoft no se incluyen ni se redistribuyen.
