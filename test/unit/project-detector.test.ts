import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProjectDetector } from '../../src/infrastructure/project/project-detector.js';

async function tempProject(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'rab-project-'));
}

test('detects Android Gradle metadata and canonical commands', async () => {
  const root = await tempProject();
  await fs.mkdir(path.join(root, 'app', 'src', 'main'), { recursive: true });
  await fs.writeFile(path.join(root, 'settings.gradle.kts'), 'include(":app")\n');
  await fs.writeFile(path.join(root, 'gradlew'), '#!/bin/sh\n');
  await fs.writeFile(path.join(root, 'app', 'build.gradle.kts'), 'android { defaultConfig { applicationId = "dev.example.app"; minSdk = 26; targetSdk = 35 } }');
  await fs.writeFile(path.join(root, 'app', 'src', 'main', 'AndroidManifest.xml'), '<manifest package="dev.example.app"/>');
  const profile = await new ProjectDetector(root, 'posix').detect();
  assert.equal(profile.kind, 'android');
  assert.equal(profile.applicationId, 'dev.example.app');
  assert.equal(profile.minSdk, 26);
  assert.equal(profile.targetSdk, 35);
  assert.deepEqual(profile.modules, ['app']);
  assert.equal(profile.commands.build?.command, './gradlew assembleDebug');
});

test('detects Node scripts without inventing commands', async () => {
  const root = await tempProject();
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', test: 'node --test', lint: 'eslint .' }, devDependencies: { typescript: '5' } }));
  const profile = await new ProjectDetector(root, 'posix').detect();
  assert.equal(profile.kind, 'node');
  assert.equal(profile.commands.build?.command, 'npm run build');
  assert.equal(profile.commands.test?.command, 'npm test');
  assert.equal(profile.commands.lint?.command, 'npm run lint');
});
