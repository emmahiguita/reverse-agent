# Upstream architecture analysis

Reverse Agent Bridge keeps its distinctive direction — **web chat as reasoning surface, Playwright as transport, local runtime as authority** — but adopts proven engineering patterns from mature open-source agents.

## Projects reviewed

| Project | Pattern adopted in AgentBridge |
|---|---|
| OpenHands | Action/observation separation; optional Docker execution sandbox; evidence that host execution should be treated as dangerous. |
| SWE-agent | Agent-Computer Interface discipline: bounded file reads, concise search/context, verification after edits. |
| Aider | Repository map with symbols/imports; Git-first workflow. |
| Cline | Layered runtime, permission seams, checkpoints/restore concept, headless automation ideas. |
| Roo Code | Read-only/reviewer roles separated from code-writing roles; orchestrated specialized modes. |
| Goose | Unified execution path per session and extensibility rather than provider-specific branching. |
| browser-use | Persistent authenticated browser sessions and CDP attachment to an existing Chromium browser. |

## What is intentionally different

AgentBridge does **not** give the SaaS page direct OS access. A chat produces structured `<agent_tool>` requests; the local policy/executor owns every filesystem, Git, process and device action. This preserves the original Reverse Agent Bridge design instead of turning the project into another API-first coding agent.

## v0.3 implementation derived from the comparison

- `ProjectDetector`: Android/Gradle, Flutter, Node, Rust, Python.
- Dynamic toolchain discovery and project metadata.
- Aider-style `repo_map` with bounded symbol/import context.
- SWE-agent-style `read_file` default window of 120 lines.
- `ErrorClassifier` for Kotlin/Java/TypeScript/Gradle/tests/Android/Python/Rust/dependency failures.
- `verify_project` completion gate and repeated-failure guard.
- `autofix`: baseline verification → repair loop → final verification → evidence.
- Git worktree isolation that mirrors the caller's dirty tracked/untracked state into a private baseline.
- Optional local checkpoint/restore tools only inside an isolated worktree.
- Optional independent SaaS reviewer with a read-only tool catalog.
- Android ADB tools: device discovery, APK install, launch, logcat, clear log, screenshot, end-to-end smoke check.
- Optional Docker execution runner with no-new-privileges, dropped capabilities, disabled network by default, memory/CPU limits.
- CDP attachment support for an existing Chromium session.
- Node fallback code search when `ripgrep` is unavailable.
- Evidence store under `.agentbridge/runs/<run-id>/`.
