import type { BrowserConnectionConfig } from '../../domain/browser-config.js';
import type { BrowserSession } from '../../domain/browser.js';
import { PlaywrightBrowserDriver } from './playwright/driver.js';
import { SeleniumBrowserDriver } from './selenium/driver.js';

export class BrowserManager {
  private readonly playwrightDriver = new PlaywrightBrowserDriver();
  private readonly seleniumDriver = new SeleniumBrowserDriver();

  async connect(config: BrowserConnectionConfig): Promise<BrowserSession> {
    switch (config.kind) {
      case 'playwright-managed':
      case 'playwright-cdp':
        return this.playwrightDriver.connect(config);
      case 'selenium-managed':
      case 'selenium-cdp':
        return this.seleniumDriver.connect(config);
      default:
        throw new Error(`Unsupported browser driver kind: ${(config as { kind: string }).kind}`);
    }
  }
}
