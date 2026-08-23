import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProcessRunner } from '../../src/infrastructure/tools/process-runner.js';
import { GitWorktreeManager } from '../../src/infrastructure/git/worktree-manager.js';

test('creates isolated worktree and reports diff without touching source checkout', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-git-'));
  const runner = new ProcessRunner();
  for (const args of [['init'], ['config', 'user.email', 'test@example.com'], ['config', 'user.name', 'Test']]) {
    const result = await runner.run('git', args, { cwd: root });
    assert.equal(result.exitCode, 0);
  }
  await fs.writeFile(path.join(root, 'a.txt'), 'one\n');
  await runner.run('git', ['add', '.'], { cwd: root });
  await runner.run('git', ['commit', '-m', 'base'], { cwd: root });

  const manager = new GitWorktreeManager(runner);
  const session = await manager.create(root, `test-${Date.now()}`);
  t.after(async () => { await manager.cleanup(session).catch(() => undefined); });
  await fs.writeFile(path.join(session.workspaceRoot, 'a.txt'), 'two\n');
  const diff = await manager.diff(session);
  assert.match(diff.patch, /\+two/);
  await fs.writeFile(path.join(session.workspaceRoot, 'new-file.txt'), 'brand-new\n');
  const diffWithNew = await manager.diff(session);
  assert.match(diffWithNew.patch, /new-file\.txt/);
  assert.match(diffWithNew.patch, /\+brand-new/);
  assert.equal((await fs.readFile(path.join(root, 'a.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'one\n');
  await assert.rejects(fs.access(path.join(root, 'new-file.txt')));
});

test('mirrors dirty source state into private baseline and excludes it from agent diff', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-git-dirty-'));
  const runner = new ProcessRunner();
  for (const args of [['init'], ['config', 'user.email', 'test@example.com'], ['config', 'user.name', 'Test']]) {
    assert.equal((await runner.run('git', args, { cwd: root })).exitCode, 0);
  }
  await fs.writeFile(path.join(root, 'a.txt'), 'base\n');
  await runner.run('git', ['add', '.'], { cwd: root });
  await runner.run('git', ['commit', '-m', 'base'], { cwd: root });
  await fs.writeFile(path.join(root, 'a.txt'), 'user-dirty\n');
  await fs.writeFile(path.join(root, 'untracked.txt'), 'user-untracked\n');
  await fs.writeFile(path.join(root, '.env'), 'SHOULD_NOT_COPY=secret\n');

  const manager = new GitWorktreeManager(runner);
  const session = await manager.create(root, `dirty-${Date.now()}`);
  t.after(async () => { await manager.cleanup(session).catch(() => undefined); });
  assert.equal(session.baselineIncludedDirtyState, true);
  assert.equal((await fs.readFile(path.join(session.workspaceRoot, 'a.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'user-dirty\n');
  assert.equal((await fs.readFile(path.join(session.workspaceRoot, 'untracked.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'user-untracked\n');
  await assert.rejects(fs.access(path.join(session.workspaceRoot, '.env')));
  assert.equal((await manager.diff(session)).patch, '');

  await fs.writeFile(path.join(session.workspaceRoot, 'a.txt'), 'agent-change\n');
  const diff = await manager.diff(session);
  assert.match(diff.patch, /\+agent-change/);
  assert.doesNotMatch(diff.patch, /\+user-dirty/);
  assert.equal((await fs.readFile(path.join(root, 'a.txt'), 'utf8')).replace(/\r\n/g, '\n'), 'user-dirty\n');
});

