import path from 'node:path';
import { Builder, Browser } from 'selenium-webdriver';
import * as chrome from 'selenium-webdriver/chrome.js';
import * as edge from 'selenium-webdriver/edge.js';
import type { BrowserDriver, BrowserSession } from '../../../domain/browser.js';
import type { BrowserConnectionConfig } from '../../../domain/browser-config.js';
import { SeleniumSession } from './session.js';

export class SeleniumBrowserDriver implements BrowserDriver<BrowserConnectionConfig> {
  async connect(config: BrowserConnectionConfig): Promise<BrowserSession> {
    if (config.kind !== 'selenium-managed' && config.kind !== 'selenium-cdp') {
      throw new Error(`Invalid Selenium config kind: ${(config as { kind: string }).kind}`);
    }

    if (config.browser === 'edge') {
      const options = new edge.Options();
      if (config.kind === 'selenium-cdp') {
        options.debuggerAddress(config.debuggerAddress);
      } else {
        options.addArguments(`--user-data-dir=${path.resolve(config.userDataDir)}`);
        if (config.profileDirectory) options.addArguments(`--profile-directory=${config.profileDirectory}`);
        if (config.headless) options.addArguments('--headless=new');
      }
      const driver = await new Builder()
        .forBrowser(Browser.EDGE)
        .setEdgeOptions(options)
        .build();
      return new SeleniumSession(config.id, driver, config.kind === 'selenium-cdp', config.keepAlive);
    }

    const options = new chrome.Options();
    if (config.kind === 'selenium-cdp') {
      options.debuggerAddress(config.debuggerAddress);
    } else {
      options.addArguments(`--user-data-dir=${path.resolve(config.userDataDir)}`);
      if (config.profileDirectory) options.addArguments(`--profile-directory=${config.profileDirectory}`);
      if (config.headless) options.addArguments('--headless=new');
    }
    const driver = await new Builder()
      .forBrowser(Browser.CHROME)
      .setChromeOptions(options)
      .build();

    return new SeleniumSession(config.id, driver, config.kind === 'selenium-cdp', config.keepAlive);
  }
}
