# Reverse Agent Bridge v0.3

A browser-mediated engineering runtime that turns a compatible SaaS chat UI into a **reasoning surface** while keeping all authority over files, Git, processes and Android devices in a local policy-controlled runtime.

```text
Web chat → Playwright/CDP → <agent_tool> → local policy → tools → sanitized <tool_result> → web chat
```

## v0.3 highlights

- Project detection for Android/Gradle, Flutter, Node, Rust and Python.
- Concise repository map with symbols/imports.
- Bounded 120-line file viewer by default.
- Structured compiler/test/runtime error classification.
- `verify_project` completion gate and repeated-failure repair guard.
- `autofix` workflow with isolated Git worktree, baseline verification, repair attempts, final verification and evidence.
- Dirty working-copy mirroring into a private worktree baseline without modifying the original checkout.
- Optional checkpoint/restore tools available only inside isolated worktrees.
- Optional independent read-only SaaS reviewer.
- Android ADB toolchain and end-to-end device smoke check.
- Optional ephemeral Docker execution sandbox for agent-controlled build/shell commands.
- CDP attachment to an existing Chromium browser.
- Node code-search fallback when ripgrep is unavailable.

## Install

```bash
npm install
npx playwright install chromium
npm run test:all
```

## Inspect a repository

```bash
npm run dev -- inspect --workspace /path/to/project
```

## Configure a web chat

Copy `config/providers/generic.example.json`, then:

```bash
npm run dev -- login --provider config/providers/my-chat.json
npm run dev -- doctor-provider --provider config/providers/my-chat.json
```

Locator priority is `data-testid/data-qa → role → label → placeholder → text → CSS`.

For an existing Chromium browser, use `config/providers/generic-cdp.example.json`. On Windows you can launch a dedicated CDP profile with:

```powershell
./scripts/start-chrome-cdp.ps1 -Port 9222
```

## Autonomous repair

```bash
npm run dev -- autofix \
  --workspace /path/to/project \
  --provider config/providers/my-chat.json \
  --repair-attempts 5 \
  --task "Fix the failing build and tests"
```

`autofix` creates an isolated Git worktree by default and will reject model completion until a fresh `verify_project` returns `passed=true` after the last source mutation.

Add an independent reviewer:

```bash
--reviewer-provider config/providers/reviewer.json
```

For Android/Flutter, request a final device smoke test:

```bash
--device-check
```

## Optional Docker sandbox

```bash
--sandbox docker \
--docker-image node:22-bookworm \
--docker-network none \
--docker-memory 4g \
--docker-cpus 2
```

Agent-controlled build/shell commands execute in an ephemeral container with dropped Linux capabilities and `no-new-privileges`. Git, ripgrep and ADB remain trusted host-side runtime utilities. The selected image must include the project's toolchain.

## Core tools

`project_info`, `repo_map`, `classify_error`, `list_files`, `read_file`, `search_code`, `write_file`, `apply_patch`, `move_path`, `delete_path`, `git_status`, `git_diff`, `build_project`, `test_project`, `lint_project`, `verify_project`, `run_command`.

Isolated worktrees additionally expose `git_checkpoint` and `git_restore_checkpoint`. Android tools are registered dynamically only when Android/Flutter plus `adb` are detected.

## Evidence

Autonomous runs persist reproducible evidence under:

```text
<original-workspace>/.agentbridge/runs/<run-id>/
```

including project profile, automation plan, baseline verification, audit JSONL, final result, patch and Git status.

## Security model

The SaaS model never receives direct OS access. The runtime enforces workspace containment, symlink escape prevention, sensitive-path blocks, secret redaction, filtered process environment, command policy, loopback API authentication and separate read-only reviewer capabilities. Docker isolation is available when host-level process isolation is required.

Browser automation is inherently provider-dependent. The adapter framework is generic; compatibility with every site forever is not claimed. Use automation only where the provider permits it.

See `README_ES.md` for the detailed Spanish guide and `UPSTREAM_ANALYSIS.md` for the architecture comparison with OpenHands, SWE-agent, Aider, Cline, Roo Code, Goose and browser-use.
