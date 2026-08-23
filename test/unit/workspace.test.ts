import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Workspace } from '../../src/infrastructure/tools/workspace.js';

test('workspace allows local paths and blocks traversal, internal state and secrets', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-workspace-'));
  const workspace = new Workspace(root);
  assert.equal(workspace.resolve('src/a.ts'), path.join(root, 'src/a.ts'));
  assert.throws(() => workspace.resolve('../escape.txt'), /escapes workspace/);
  assert.throws(() => workspace.resolve('.env'), /Sensitive file/);
  assert.throws(() => workspace.resolve('.git/config'), /Sensitive directory/);
  assert.throws(() => workspace.resolve('.browser-profiles/qwen/Default/Cookies'), /Sensitive directory/);
  assert.throws(() => workspace.resolve('.agentbridge/audit.jsonl'), /Sensitive directory/);
});

test('workspace blocks symlink escape', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-workspace-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-outside-'));
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
  const link = path.join(root, 'link');
  try {
    await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    return; // Some restricted CI environments disallow symlink creation.
  }
  const workspace = new Workspace(root);
  await workspace.ensureExists();
  await assert.rejects(workspace.resolveExisting('link/secret.txt'), /symlink/);
});
