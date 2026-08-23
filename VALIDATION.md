# Validation report — Reverse Agent Bridge v0.3.0

Date: 2026-08-22

## What was validated in this environment

### TypeScript / source structure

- Global TypeScript 5.8.3 successfully parsed/emitted **all** `src/**/*.ts` and `test/**/*.ts` with `noCheck` into an isolated `/tmp` output directory: **PASS**.
- The repository's real `npm run typecheck` cannot run here because `@types/node` and the npm dependencies are not installed. `npm view zod version` still fails with `EAI_AGAIN registry.npmjs.org`, confirming the container has no usable npm DNS/network path.
- No production `node_modules` or temporary stubs were added to the repository.

### Executed core tests

The dependency-free compiled tests were executed with Node 22 against the actual v0.3 source code:

1. Kotlin compiler error classification: PASS
2. Android runtime crash classification: PASS
3. Android/Gradle project detection + canonical commands: PASS
4. Node project/script detection: PASS
5. Concise repo-map + sensitive-file exclusion: PASS
6. Real Git worktree isolation + tracked and **new untracked** agent changes in final patch + original checkout untouched: PASS
7. Dirty tracked/untracked caller state mirrored into a private baseline; `.env` not copied; baseline excluded from agent diff: PASS

Result: **7/7 PASS**.

### Security properties exercised by the code/test path

- Source checkout remains unchanged while AgentBridge edits the temporary worktree.
- Dirty user state is captured as a private worktree baseline rather than being confused with agent changes.
- Sensitive untracked files such as `.env` are not mirrored into the autonomous worktree.
- New files created by the agent are included in `changes.patch` (not silently omitted by normal Git diff semantics).
- Checkpoint staging excludes `.agentbridge/**` and `.browser-profiles/**`.
- Workspace logical controls from v0.2 remain: traversal, absolute-path, symlink escape and common secrets/credential paths are blocked from model tools.
- Host build/test execution is **not** implicitly trusted by `autofix`: it requires `--trust-workspace`/approval unless execution uses the Docker sandbox.

## v0.3 architecture implemented

- ProjectDetector / AutoToolchain: Android/Gradle, Flutter, Node, Rust, Python.
- Aider-style bounded repository map.
- SWE-agent-style bounded reads/search behavior.
- Structured ErrorClassifier.
- `verify_project` completion gate.
- Repair loop with attempt budget and repeated-failure fingerprint guard.
- Git worktree-per-task isolation, dirty-baseline capture, checkpoints and restore.
- Deterministic `autofix` workflow and evidence store.
- Independent read-only SaaS reviewer.
- Android ADB tools and end-to-end device smoke check.
- Optional Docker process sandbox (`network=none`, `no-new-privileges`, `cap-drop=ALL`).
- CDP attachment configuration for an existing Chromium instance.
- Node search fallback when `ripgrep` is unavailable.

## What is NOT claimed as validated here

Because npm/Chromium dependencies cannot be downloaded in this container, the following must still be run on a normal development machine before calling a release production-verified:

```powershell
npm install
npx playwright install chromium
npm run test:all
```

That command performs the real TypeScript typecheck with installed declarations, the complete unit/security suite, and Playwright browser E2E.

Also not claimed as universally certified:

- Provider-specific production manifests for every SaaS web chat. The adapter framework is generic, but live DOM/login/rate-limit/ToS behavior must be verified per provider.
- Docker toolchain images for every target project. The user supplies an image containing the required compiler/SDK.
- Real ADB/device execution in this Linux container because no Android device/SDK is attached here.
- N-agent consensus, Tree-sitter/LSP semantic dependency graph, visual QA and scheduling/orchestration across machines remain future layers; v0.3 implements the real two-role coder + independent reviewer path, not the entire long-term platform roadmap.

## Recommended first verification on Windows

```powershell
npm install
npx playwright install chromium
npm run test:all
npm run dev -- inspect --workspace "C:\Proyectos\MiApp"
```

For a repository you control and trust:

```powershell
npm run dev -- autofix `
  --workspace "C:\Proyectos\MiApp" `
  --provider config/providers/mi-chat.json `
  --trust-workspace `
  --task "Corrige el build y tests hasta que verify_project pase."
```

For third-party/untrusted repositories, prefer Docker or keep the approval gate enabled.
