# vs-tauri

**Todo Visual Studio Code compilado con Rustron, desde este mismo repo.** El árbol completo de VS Code OSS (`microsoft/vscode`, v1.152.0) vive vendorizado en [`vscode/`](vscode/) dentro de este repositorio — sin clonar nada fuera, sin rutas de salida inventadas. Se compila desde ahí y el workbench web resultante se empaqueta dentro de una app **Rustron**: motor Rust (`tao` + `wry`, webview del sistema — WebView2 / WKWebView / WebKitGTK, **sin Chromium, sin Electron**) con proceso principal en **Bun** en vez de Node. El workflow de desarrollo es el de Electron, sin comandos Rust para la app:

```bash
bun run start      # desarrolla: Rustron + Bun main + renderer HTML
bun run package    # UN ejecutable single-file en ./out/vs-tauri-<os>-<arch>/vs-tauri(.exe)
bun run make       # single-file + copia comprimida .tar.gz / .zip
```

## Estructura del repo

```
vs-tauri/
├── vscode/            # ← VS Code OSS completo vendorizado (1.152.0, sin .git ni artefactos)
├── scripts/
│   └── build-web.sh   # compila vscode/ → ./vscode-web (raíz de la app)
├── server.ts          # servidor Bun del workbench (/static + placeholders upstream)
├── main.ts            # proceso principal Bun + puente WSL por IPC
├── cli/rustron.ts     # CLI estilo Electron: start / package / make
└── .github/workflows/build.yml
```

## Compilación en la nube (GitHub Actions)

El workflow `.github/workflows/build.yml` hace exactamente eso en cada push a `main` (y en tags `v*`), **sin clonar VS Code en CI**: el checkout ya trae `vscode/` vendorizado.

1. Instala Bun, Node 24 (VS Code 1.152 exige 24.23 x64) y pnpm 12.26.0.
2. Compila desde `vscode/`: `pnpm install && pnpm run gulp vscode-web`. Como el árbol vive en `vscode/`, `BUILD_ROOT` de gulp es la raíz de la app y la salida empaquetada queda directamente en `./vscode-web/`, que es donde `server.ts` la sirve y Rustron la empaqueta — sin copia intermedia.
3. Empaqueta con Rustron: `bun run make` produce **un único ejecutable** (`vs-tauri.exe` en Windows, `vs-tauri` en Linux/macOS) con todo embebido dentro: motor Rustron + Bun + `main.ts`/`server.ts`/`index.html` + `vscode-web/` completo. Formato `RSTAPv1` (ver `bundle.rs` en el repo Rustron).
4. Publica artefactos descargables: `vs-tauri-<os>-<arch>` y `vscode-web-<os>-<arch>` para Linux, Windows y macOS.

## Compilación local

Requisitos en tu máquina: **Bun**, **Node 24.23+ x64** y **pnpm 12** (VS Code 1.152 los exige; el script falla si Node no es 24). No necesitas Rust ni clonar VS Code aparte: la fuente ya viene vendorizada en `vscode/`.

```bash
git clone https://github.com/codeslimedev-creator/vs-tauri.git
cd vs-tauri
corepack enable && corepack prepare pnpm@12.26.0 --activate   # pnpm del packageManager de VS Code
bun run build:web    # Node 24.23 x64 + pnpm: compila ./vscode → ./vscode-web
bun run serve:web    # http://127.0.0.1:49152/
bun run start        # app Rustron (ventana con el workbench)
bun run make         # UN ejecutable en out/vs-tauri-<os>-<arch>/vs-tauri(.exe) + .tar.gz/.zip
```

En Windows (PowerShell) es lo mismo: instala Bun y Node 24 LTS x64, activa pnpm con corepack y ejecuta los `bun run …` desde la raíz del repo. `bun run make` descarga el motor Rustron de Releases y deja el paquete listo para repartir.

### Qué trae el paquete y cómo se ejecuta

`bun run make` produce **un único ejecutable autocontenido** (como el build portable de Electron, pero con el webview del sistema en vez de Chromium): `vs-tauri.exe` (Windows) o `vs-tauri` (Linux/macOS). Dentro viajan, en un bundle embebido `RSTAPv1`: el motor Rustron, el binario de Bun, `main.ts`, `server.ts`, `index.html` y la carpeta completa `vscode-web/` con el workbench compilado y sus extensiones OSS. **Copia ese único archivo a cualquier carpeta y ejecútalo**: no necesita nada al lado. Al arrancar, el renderer se sirve desde memoria vía `rustron://app/`; Bun, `main.ts`, `server.ts` y `vscode-web/` se extraen solos a una carpeta temporal; `main.ts` lanza `server.ts` en `http://127.0.0.1:49152/` y el workbench se carga en el iframe. El `.tar.gz`/`.zip` que acompaña es solo la copia comprimida de ese mismo ejecutable para repartirlo. (El antiguo layout de carpeta con archivos sueltos sigue disponible con `bun run package --folder` / `make --folder`, solo por compatibilidad.)

`server.ts` (Bun) sirve `vscode-web/` bajo `/static` y rellena los placeholders reales del `workbench.html` upstream (`WORKBENCH_WEB_CONFIGURATION`, `WORKBENCH_WEB_BASE_URL`, nonce, NLS), respetando `?folder=` / `?workspace=`. El target `web` de gulp produce el bundle embedder `workbench.web.main.internal.js` (no el shell `workbench.js`, que es del target `server-web`); el servidor reescribe el script cuando falta el shell. Si falta el build web, muestra una página de estado honesta en vez de un editor falso.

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

En Linux/macOS responden `{ available: false, … }` sin inventar soporte. **WSL real aún no está verificado** hasta probarlo en un host Windows con `wsl.exe`.

## Honestidad técnica

Esto no es el binario de escritorio de VS Code recompilado sobre APIs Electron: VS Code desktop exige el runtime Electron (`src/vs/code/electron-main`), que Rustron no implementa. El camino real y soportado es el **build web oficial** de VS Code OSS servido dentro de la ventana Rustron. WSL real solo se verifica en un host Windows con `wsl.exe`.

## Licencias

VS Code OSS: MIT (Microsoft); el artefacto `vscode-web` conserva sus licencias y avisos. Rustron: MIT. Las extensiones propietarias de Microsoft no se incluyen ni se redistribuyen.
