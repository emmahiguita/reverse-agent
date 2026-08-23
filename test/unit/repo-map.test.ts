import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../../src/infrastructure/tools/workspace.js';
import { RepoMapBuilder } from '../../src/infrastructure/project/repo-map.js';

test('builds concise symbol map and excludes secrets', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-map-'));
  await fs.writeFile(path.join(root, 'main.ts'), 'import { x } from "./x";\nexport class Engine {}\nexport function run() {}\n');
  await fs.writeFile(path.join(root, '.env'), 'SECRET=x');
  const workspace = new Workspace(root);
  await workspace.ensureExists();
  const map = await new RepoMapBuilder(workspace).build();
  assert.match(map.text, /class Engine/);
  assert.match(map.text, /function run/);
  assert.doesNotMatch(map.text, /\.env/);
});
