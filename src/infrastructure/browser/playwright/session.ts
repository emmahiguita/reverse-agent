import type { BrowserContext, Page, Locator } from 'playwright';
import type { BrowserElement, BrowserSession, BrowserTabMatch, TestingAttribute } from '../../../domain/browser.js';
import type { LocatorConfig } from '../../../domain/provider-config.js';
import { buildPlaywrightLocator, priority } from './locator.js';

export class PlaywrightElement implements BrowserElement {
  constructor(private readonly locator: Locator) {}

  async fill(text: string): Promise<void> {
    await this.locator.fill(text);
  }

  async click(): Promise<void> {
    await this.locator.click();
  }

  async press(key: string): Promise<void> {
    await this.locator.press(key);
  }

  async innerText(): Promise<string> {
    return this.locator.innerText();
  }
}

export class PlaywrightSession implements BrowserSession {
  private activePage: Page | null;

  constructor(
    readonly connectionId: string,
    private readonly context: BrowserContext,
    private readonly attached: boolean,
    private readonly keepAlive: boolean,
    initialPage?: Page
  ) {
    this.activePage = initialPage ?? this.context.pages()[0] ?? null;
  }

  private async getPage(): Promise<Page> {
    if (!this.activePage) {
      this.activePage = this.context.pages()[0] ?? await this.context.newPage();
    }
    return this.activePage;
  }

  async currentUrl(): Promise<string> {
    const page = await this.getPage();
    return page.url();
  }

  async goto(url: string): Promise<void> {
    const page = await this.getPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
  }

  async selectTab(match: BrowserTabMatch, fallbackUrl: string): Promise<void> {
    const pages = this.context.pages();
    const urlRegex = match.urlPattern ? new RegExp(match.urlPattern, 'i') : undefined;
    const titleRegex = match.titlePattern ? new RegExp(match.titlePattern, 'i') : undefined;

    for (const page of pages) {
      const url = page.url();
      const title = await page.title().catch(() => '');
      if ((!urlRegex || urlRegex.test(url)) && (!titleRegex || titleRegex.test(title))) {
        this.activePage = page;
        await page.bringToFront().catch(() => undefined);
        return;
      }
    }

    if (match.openIfMissing) {
      if (pages.length === 1 && pages[0]?.url() === 'about:blank') {
        this.activePage = pages[0];
        await this.activePage.goto(fallbackUrl, { waitUntil: 'domcontentloaded' });
      } else {
        const newPage = await this.context.newPage();
        this.activePage = newPage;
        await newPage.goto(fallbackUrl, { waitUntil: 'domcontentloaded' });
      }
    }
  }

  async firstVisible(configs: LocatorConfig[], timeoutMs = 2500): Promise<BrowserElement | null> {
    const page = await this.getPage();
    const ranked = [...configs].sort((a, b) => priority(b.kind) - priority(a.kind));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const config of ranked) {
        const locator = buildPlaywrightLocator(page, config);
        const count = await locator.count().catch(() => 0);
        for (let i = 0; i < count; i += 1) {
          const item = locator.nth(i);
          if (await item.isVisible().catch(() => false)) {
            return new PlaywrightElement(item);
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  }

  async count(configs: LocatorConfig[]): Promise<number> {
    const page = await this.getPage();
    for (const config of configs) {
      const locator = buildPlaywrightLocator(page, config);
      const count = await locator.count().catch(() => 0);
      if (count > 0) return count;
    }
    return 0;
  }

  async lastText(configs: LocatorConfig[]): Promise<string> {
    const page = await this.getPage();
    for (const config of configs) {
      const locator = buildPlaywrightLocator(page, config);
      const count = await locator.count().catch(() => 0);
      if (count > 0) {
        return (await locator.nth(count - 1).innerText().catch(() => '')).trim();
      }
    }
    return '';
  }

  async bodyText(): Promise<string> {
    const page = await this.getPage();
    return page.locator('body').innerText().catch(() => '');
  }

  async anyVisible(configs: LocatorConfig[], timeoutMs = 100): Promise<boolean> {
    return (await this.firstVisible(configs, timeoutMs)) !== null;
  }

  async discoverTestingAttributes(limit = 200): Promise<TestingAttribute[]> {
    const page = await this.getPage();
    return page.evaluate((maxCount) => {
      const result: Array<{ attribute: string; value: string; tag: string }> = [];
      const seen = new Set<string>();
      for (const el of document.querySelectorAll('*')) {
        for (const attr of el.attributes) {
          if (!/^data-(test(id)?|qa|pw|cy|ti)/i.test(attr.name)) continue;
          if (!attr.value) continue;
          const key = `${attr.name}\0${attr.value}`;
          if (seen.has(key)) continue;
          seen.add(key);
          result.push({ attribute: attr.name, value: attr.value, tag: el.tagName.toLowerCase() });
          if (result.length >= maxCount) return result;
        }
      }
      return result;
    }, limit);
  }

  async close(): Promise<void> {
    if (!this.attached || !this.keepAlive) {
      await this.context.close().catch(() => undefined);
    }
  }
}
