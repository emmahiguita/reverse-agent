import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type ChromiumFamily = 'chrome' | 'edge';

export interface ChromiumProfile {
  browser: ChromiumFamily;
  directory: string;
  name: string;
  lastUsed: boolean;
}

export class ProfileDiscoveryService {
  async discover(browser: ChromiumFamily, customRoot?: string): Promise<ChromiumProfile[]> {
    const root = customRoot ?? chromiumRoot(browser);
    const localStatePath = path.join(root, 'Local State');
    let raw: string;
    try {
      raw = await fs.readFile(localStatePath, 'utf8');
    } catch {
      return [];
    }

    try {
      const state = JSON.parse(raw) as {
        profile?: {
          last_used?: string;
          info_cache?: Record<string, { name?: string; shortcut_name?: string }>;
        };
      };
      const cache = state.profile?.info_cache ?? {};
      const lastUsed = state.profile?.last_used ?? '';
      return Object.entries(cache)
        .map(([directory, value]) => ({
          browser,
          directory,
          name: value.name ?? value.shortcut_name ?? directory,
          lastUsed: directory === lastUsed
        }))
        .sort((a, b) => Number(b.lastUsed) - Number(a.lastUsed));
    } catch {
      return [];
    }
  }
}

export function chromiumRoot(browser: ChromiumFamily): string {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return browser === 'chrome'
      ? path.join(local, 'Google', 'Chrome', 'User Data')
      : path.join(local, 'Microsoft', 'Edge', 'User Data');
  }
  if (process.platform === 'darwin') {
    return browser === 'chrome'
      ? path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
      : path.join(home, 'Library', 'Application Support', 'Microsoft Edge');
  }
  return browser === 'chrome'
    ? path.join(home, '.config', 'google-chrome')
    : path.join(home, '.config', 'microsoft-edge');
}
