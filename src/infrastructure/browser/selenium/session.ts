import { By, Key, type WebDriver, type WebElement } from 'selenium-webdriver';
import type { BrowserElement, BrowserSession, BrowserTabMatch, TestingAttribute } from '../../../domain/browser.js';
import type { LocatorConfig } from '../../../domain/provider-config.js';
import { findElements, priority } from './locator.js';

export class SeleniumElement implements BrowserElement {
  constructor(private readonly element: WebElement) {}

  async fill(text: string): Promise<void> {
    await this.element.click();
    await this.element.sendKeys(Key.chord(process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL, 'a'));
    await this.element.sendKeys(Key.BACK_SPACE);
    await this.element.sendKeys(text);
  }

  async click(): Promise<void> {
    await this.element.click();
  }

  async press(key: string): Promise<void> {
    const normalized = key.toLowerCase() === 'enter' ? Key.ENTER : key;
    await this.element.sendKeys(normalized);
  }

  async innerText(): Promise<string> {
    return this.element.getText();
  }
}

export class SeleniumSession implements BrowserSession {
  constructor(
    readonly connectionId: string,
    private readonly driver: WebDriver,
    private readonly attached: boolean,
    private readonly keepAlive: boolean
  ) {}

  async currentUrl(): Promise<string> {
    return this.driver.getCurrentUrl();
  }

  async goto(url: string): Promise<void> {
    await this.driver.get(url);
  }

  async selectTab(match: BrowserTabMatch, fallbackUrl: string): Promise<void> {
    const handles = await this.driver.getAllWindowHandles();
    const urlRegex = match.urlPattern ? new RegExp(match.urlPattern, 'i') : undefined;
    const titleRegex = match.titlePattern ? new RegExp(match.titlePattern, 'i') : undefined;

    for (const handle of handles) {
      await this.driver.switchTo().window(handle);
      const url = await this.driver.getCurrentUrl().catch(() => '');
      const title = await this.driver.getTitle().catch(() => '');
      if ((!urlRegex || urlRegex.test(url)) && (!titleRegex || titleRegex.test(title))) {
        return;
      }
    }

    if (match.openIfMissing) {
      await this.driver.get(fallbackUrl);
    }
  }

  async firstVisible(configs: LocatorConfig[], timeoutMs = 2500): Promise<BrowserElement | null> {
    const ranked = [...configs].sort((a, b) => priority(b.kind) - priority(a.kind));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const config of ranked) {
        const elements = await findElements(this.driver, config);
        for (const element of elements) {
          if (await element.isDisplayed().catch(() => false)) {
            return new SeleniumElement(element);
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  }

  async count(configs: LocatorConfig[]): Promise<number> {
    for (const config of configs) {
      const elements = await findElements(this.driver, config);
      if (elements.length > 0) return elements.length;
    }
    return 0;
  }

  async lastText(configs: LocatorConfig[]): Promise<string> {
    for (const config of configs) {
      const elements = await findElements(this.driver, config);
      if (elements.length > 0) {
        return (await elements[elements.length - 1]!.getText()).trim();
      }
    }
    return '';
  }

  async bodyText(): Promise<string> {
    return this.driver.findElement(By.css('body')).getText();
  }

  async anyVisible(configs: LocatorConfig[], timeoutMs = 100): Promise<boolean> {
    return (await this.firstVisible(configs, timeoutMs)) !== null;
  }

  async discoverTestingAttributes(limit = 200): Promise<TestingAttribute[]> {
    const script = `
      const limit = arguments[0];
      const result = [];
      const seen = new Set();
      for (const el of document.querySelectorAll('*')) {
        for (const attr of el.attributes) {
          if (!/^data-(test(id)?|qa|pw|cy|ti)/i.test(attr.name)) continue;
          if (!attr.value) continue;
          const key = attr.name + '\\0' + attr.value;
          if (seen.has(key)) continue;
          seen.add(key);
          result.push({ attribute: attr.name, value: attr.value, tag: el.tagName.toLowerCase() });
          if (result.length >= limit) return result;
        }
      }
      return result;
    `;
    return (await this.driver.executeScript(script, limit)) as TestingAttribute[];
  }

  async close(): Promise<void> {
    if (!this.attached || !this.keepAlive) {
      await this.driver.quit().catch(() => undefined);
    }
  }
}
