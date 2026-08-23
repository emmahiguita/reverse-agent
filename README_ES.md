# Reverse Agent Bridge v0.4 — Runtime de ingeniería verificable

Reverse Agent Bridge desacopla completamente el motor de navegación del núcleo del agente:

```text
Chat SaaS web
    ↓
Multi-Engine Browser Runtime (Playwright / Selenium)
    ↓
Protocolo <agent_tool>
    ↓
Policy Engine local
    ↓
Workspace / Git / Build / Tests / ADB
    ↓
Resultado real + sanitización
    ↓
<tool_result>
    ↓
Chat SaaS
```

El chat web **no obtiene acceso directo al PC**. Solo solicita acciones estructuradas. El runtime local valida rutas, permisos, secretos, procesos, Git y dispositivos.

## Novedades de v0.4

- **Browser Runtime Multi-Motor (SOLID)**: Contratos desacoplados `BrowserDriver` y `BrowserSession`.
- **Soporte Playwright y Selenium**: Compatibilidad completa con Playwright (perfiles persistentes y CDP) y Selenium WebDriver (Selenium Manager para ChromeDriver automático y CDP).
- **BrowserPool**: Pool de sesiones con estados de salud (`connecting`, `healthy`, `busy`, `degraded`, `disconnected`) y auto-reconexión protegida de un solo intento.
- **ProfileDiscoveryService**: Descubrimiento seguro de perfiles de Google Chrome y Microsoft Edge desde `Local State` sin acceder a credenciales.
- **Separación de Configuraciones**: Definiciones de navegador en `config/browsers/` y manifiestos de sitios en `config/providers/` con `browserRef` y selección determinista de pestaña por regex.
- **Detección de Proyectos**: Android/Gradle, Flutter, Node, Rust y Python.
- **Git Worktrees & Verificación**: Baseline privado para worktrees, clasificador de errores y gates de verificación obligatorios.
- **Herramientas Android/ADB y Sandbox Docker**: Acciones ADB y ejecución aislada en contenedores con privilegios reducidos.

## Instalación

```powershell
cd reverse-agent-bridge
npm install
npx playwright install chromium
npm run test:all
```

O:

```powershell
./scripts/setup.ps1
```

## 1. Inspeccionar un proyecto sin usar IA

```powershell
npm run dev -- inspect --workspace "C:\Proyectos\MiApp"
```

Devuelve tipo de proyecto, lenguajes, módulos, `applicationId`, SDK Android cuando sea detectable, toolchain y `repo_map`.

## 2. Conectar un chat mediante perfil Playwright

Copia `config/providers/generic.example.json` y ajusta URL/locators.

```powershell
npm run dev -- login --provider config/providers/mi-chat.json
npm run dev -- doctor-provider --provider config/providers/mi-chat.json
```

Prioridad de locator:

```text
data-testid / data-qa
→ role
→ label
→ placeholder
→ text
→ CSS
```

## 3. Conectar a Chrome existente mediante CDP

Windows:

```powershell
./scripts/start-chrome-cdp.ps1 -Port 9222
```

Usa un perfil dedicado para no depender del perfil normal del navegador. Luego copia:

```text
config/providers/generic-cdp.example.json
```

y configura la URL del chat.

## 4. Ejecución normal

```powershell
npm run dev -- run `
  --workspace "C:\Proyectos\MiApp" `
  --provider config/providers/mi-chat.json `
  --task "Analiza el proyecto y corrige el problema."
```

Con worktree y gate de verificación:

```powershell
npm run dev -- run `
  --workspace "C:\Proyectos\MiApp" `
  --provider config/providers/mi-chat.json `
  --worktree `
  --trust-workspace `
  --require-verify `
  --repair-attempts 5 `
  --task "Corrige el build hasta que las verificaciones pasen."
```

## 5. Modo recomendado: `autofix`

`autofix` crea un worktree aislado por defecto, captura un baseline real, ejecuta verificación inicial, entrega el error clasificado al modelo y **rechaza `<agent_final>` hasta que `verify_project` pase después de la última modificación**.

```powershell
npm run dev -- autofix `
  --workspace "C:\Proyectos\MiApp" `
  --provider config/providers/mi-chat.json `
  --task "Corrige los errores de compilación y tests." `
  --repair-attempts 5 `
  --trust-workspace
```

El checkout original no se modifica. Al final se informa el worktree/branch para revisar y queda evidencia en:

```text
<workspace-original>/.agentbridge/runs/<run-id>/
```

Incluye `run.json`, `plan.json`, `project.json`, `initial-verification.json`, `audit.jsonl`, `changes.patch`, `git-status.txt` y resultado final.

### Revisión multi-agente opcional

Puedes usar un segundo chat web como revisor independiente:

```powershell
npm run dev -- autofix `
  --workspace "C:\Proyectos\MiApp" `
  --provider config/providers/qwen.json `
  --reviewer-provider config/providers/otro-chat.json `
  --task "Corrige el bug y valida regresiones."
```

El revisor recibe un runtime **read-only**: `project_info`, `repo_map`, lectura/búsqueda y Git diff. No se registran tools de escritura/build/shell para esa sesión. Si no devuelve `APPROVED`, el run no se marca como exitoso.

## 6. Android / ADB

Cuando el proyecto es Android/Flutter y `adb` existe en PATH, el catálogo incorpora automáticamente:

```text
adb_devices
adb_install
adb_launch
adb_logcat
adb_clear_logcat
adb_screenshot
android_device_check
```

Para permitir acciones que mutan el dispositivo:

```powershell
--allow-device
```

Para obligar un smoke test al final de `autofix`:

```powershell
npm run dev -- autofix `
  --workspace "C:\Proyectos\AndroidApp" `
  --provider config/providers/mi-chat.json `
  --device-check `
  --task "Corrige la app y valida que arranque sin crash."
```

El smoke check encuentra el APK reciente, instala con `adb install -r`, limpia logcat, lanza la app, espera y clasifica `FATAL EXCEPTION`, `Caused by` y ANR relevantes.

## 7. Sandbox fuerte opcional con Docker

El filesystem del bridge sigue restringido lógicamente. Para ejecutar **build/shell controlado por el agente** en aislamiento de proceso:

```powershell
npm run dev -- autofix `
  --workspace "C:\Proyectos\NodeApp" `
  --provider config/providers/mi-chat.json `
  --sandbox docker `
  --docker-image node:22-bookworm `
  --docker-network none `
  --docker-memory 4g `
  --docker-cpus 2 `
  --task "Corrige el build."
```

El contenedor es efímero, monta solo el workspace, elimina capacidades Linux, activa `no-new-privileges` y no tiene red por defecto. La imagen debe contener el toolchain requerido por el proyecto.

## 8. Tools locales

Base:

```text
project_info
repo_map
classify_error
list_files
read_file
search_code
write_file
apply_patch
move_path
delete_path
git_status
git_diff
build_project
test_project
lint_project
verify_project
run_command
```

Dentro de un worktree aislado también:

```text
git_checkpoint
git_restore_checkpoint
```

ADB se añade dinámicamente solo cuando corresponde y está disponible.

## 9. Seguridad

- Workspace acotado; bloquea rutas absolutas, traversal y symlink escape.
- Bloquea `.git`, `.agentbridge`, perfiles de navegador, SSH/cloud credentials, `.env*`, keystores y `local.properties` desde tools del modelo.
- Secret redaction antes de devolver resultados al SaaS.
- Environment de procesos filtrado.
- Shell desactivado por defecto y comandos destructivos explícitamente denegados.
- Builds/tests en host requieren `--trust-workspace` o aprobación, incluso en `autofix`; el worktree protege Git pero no sustituye aislamiento de procesos. Con `--sandbox docker`, la ejecución del toolchain queda dentro del contenedor.
- Acciones ADB mutantes requieren habilitación y aprobación.
- API HTTP solo loopback + Bearer token + protección Host/Origin.
- Revisor multi-agente usa catálogo read-only.
- El modelo no puede finalizar un `autofix` con verificación fallida.

## 10. API local

```powershell
$env:RAB_API_TOKEN = "un-token-largo-y-aleatorio"
npm run dev -- serve --workspace "C:\Proyectos\MiApp"
```

```text
GET  /health
GET  /v1/tools
POST /v1/tools/:name
```

## 11. Validación

```powershell
npm run typecheck
npm test
npm run test:e2e
```

Los tests nuevos cubren detector de proyectos, clasificación de errores, repo-map y worktrees reales —incluyendo la reproducción de un checkout con cambios sin commit sin modificar el original.

Consulta `UPSTREAM_ANALYSIS.md` para ver qué patrones se tomaron de OpenHands, SWE-agent, Aider, Cline, Roo Code, Goose y browser-use.

## Importante

La arquitectura del adapter es genérica, pero **ningún selector web puede garantizar compatibilidad eterna con “cualquier chat”**. Cada proveedor puede cambiar DOM, límites o reglas de automatización. Usa browser adapters únicamente donde el servicio lo permita y conserva APIs/CLI/modelos locales como rutas alternativas cuando corresponda.
