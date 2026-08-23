import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProfileDiscoveryService } from '../../src/infrastructure/browser/profile-discovery.js';

test('profile discovery extracts metadata and sorts last-used first without reading sensitive data', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-profile-test-'));
  const mockLocalState = {
    profile: {
      last_used: 'Profile 2',
      info_cache: {
        'Default': { name: 'Personal' },
        'Profile 2': { name: 'Work AI', shortcut_name: 'Work' },
        'Profile 3': { name: 'Testing' }
      }
    }
  };

  await fs.writeFile(path.join(tmpDir, 'Local State'), JSON.stringify(mockLocalState, null, 2));

  const service = new ProfileDiscoveryService();
  const profiles = await service.discover('chrome', tmpDir);

  assert.equal(profiles.length, 3);
  assert.equal(profiles[0]?.directory, 'Profile 2');
  assert.equal(profiles[0]?.name, 'Work AI');
  assert.equal(profiles[0]?.lastUsed, true);

  assert.equal(profiles[1]?.lastUsed, false);
  assert.equal(profiles[2]?.lastUsed, false);
});

test('profile discovery returns empty array if Local State is missing', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rab-profile-missing-'));
  const service = new ProfileDiscoveryService();
  const profiles = await service.discover('chrome', tmpDir);
  assert.deepEqual(profiles, []);
});
