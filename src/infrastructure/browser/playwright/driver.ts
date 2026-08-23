import path from 'node:path';
import { chromium } from 'playwright';
import type { BrowserDriver, BrowserSession } from '../../../domain/browser.js';
import type { BrowserConnectionConfig } from '../../../domain/browser-config.js';
import { PlaywrightSession } from './session.js';

export class PlaywrightBrowserDriver implements BrowserDriver<BrowserConnectionConfig> {
  async connect(config: BrowserConnectionConfig): Promise<BrowserSession> {
    if (config.kind === 'playwright-cdp') {
      const browser = await chromium.connectOverCDP(config.cdpUrl);
      const contexts = browser.contexts();
      const context = contexts[0] ?? await browser.newContext();
      return new PlaywrightSession(config.id, context, true, config.keepAlive);
    }

    if (config.kind === 'playwright-managed') {
      const userDataDir = path.resolve(config.userDataDir);
      const args = [
        '--disable-blink-features=AutomationControlled',
        '--no-first-run',
        '--no-default-browser-check'
      ];
      if (config.profileDirectory) {
        args.push(`--profile-directory=${config.profileDirectory}`);
      }

      const options: Parameters<typeof chromium.launchPersistentContext>[1] = {
        headless: config.headless,
        channel: config.channel,
        viewport: { width: 1280, height: 900 },
        args
      };
      if (config.executablePath) {
        options.executablePath = config.executablePath;
      }

      const context = await chromium.launchPersistentContext(userDataDir, options);

      return new PlaywrightSession(config.id, context, false, config.keepAlive);
    }

    throw new Error(`Invalid Playwright config kind: ${(config as { kind: string }).kind}`);
  }
}
