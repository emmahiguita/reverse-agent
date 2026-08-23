import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import type { ChatProvider } from '../../domain/interfaces.js';
import type { ProviderConfig } from '../../domain/provider-config.js';
import { LocatorResolver } from './locator-resolver.js';

export class UniversalBrowserProvider implements ChatProvider {
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private page: Page | undefined;
  private responseBaselineCount = 0;
  private responseBaselineBody = '';
  private lastSentText = '';

  constructor(private readonly config: ProviderConfig) {}

  async open(): Promise<void> {
    await this.openInternal(true);
  }

  async openForLogin(): Promise<void> {
    await this.openInternal(false);
  }

  private async openInternal(requireComposer: boolean): Promise<void> {
    if (this.page) return;
    if (this.config.cdpUrl) {
      this.browser = await chromium.connectOverCDP(this.config.cdpUrl);
      this.context = this.browser.contexts()[0];
      if (!this.context) throw new Error('CDP browser did not expose a browser context');
      const targetHost = safeHost(this.config.url);
      this.page = this.context.pages().find((candidate) => safeHost(candidate.url()) === targetHost) ?? this.context.pages()[0] ?? await this.context.newPage();
    } else {
      const profileDir = path.resolve(this.config.profileDir ?? '.profile');
      const launchOptions: Parameters<typeof chromium.launchPersistentContext>[1] = {
        viewport: { width: 1440, height: 1000 }
      };
      if (this.config.headless !== undefined) launchOptions.headless = this.config.headless;
      this.context = await chromium.launchPersistentContext(profileDir, launchOptions);
      this.page = this.context.pages()[0] ?? await this.context.newPage();
    }
    this.page.setDefaultTimeout(15_000);
    if (safeHost(this.page.url()) !== safeHost(this.config.url)) {
      await this.page.goto(this.config.url, { waitUntil: 'domcontentloaded', timeout: this.config.timeouts.navigationMs });
    }
    if (requireComposer) await this.waitForComposer();
  }

  async diagnoseLocators(): Promise<{
    provider: string;
    url: string;
    selected: Record<string, unknown>;
    discoveredTestingAttributes: Array<{ attribute: string; value: string; tag: string }>;
  }> {
    await this.openInternal(false);
    const page = this.requirePage();
    const resolver = new LocatorResolver(page);
    const groups: Record<string, ProviderConfig['composer']> = {
      composer: this.config.composer,
      send: this.config.send,
      assistantMessages: this.config.assistantMessages,
      generationIndicators: this.config.generationIndicators
    };
    const selected: Record<string, unknown> = {};
    for (const [name, configs] of Object.entries(groups)) {
      const match = await resolver.firstVisibleDetailed(configs, 500);
      selected[name] = match ? { config: match.config, priority: match.priority } : null;
    }

    const discoveredTestingAttributes = await page.locator('*').evaluateAll((elements) => {
      const out: Array<{ attribute: string; value: string; tag: string }> = [];
      const seen = new Set<string>();
      for (const element of elements) {
        for (const attr of Array.from((element as Element).attributes) as Attr[]) {
          if (!/^data-(?:test(?:id)?|qa|pw|cy|ti)[a-z0-9_-]*$/i.test(attr.name) || !attr.value) continue;
          const key = `${attr.name}\0${attr.value}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ attribute: attr.name, value: attr.value, tag: element.tagName.toLowerCase() });
          if (out.length >= 200) return out;
        }
      }
      return out;
    });

    return { provider: this.config.name, url: page.url(), selected, discoveredTestingAttributes };
  }

  async bootstrap(systemContract: string): Promise<void> {
    await this.send(`${systemContract}\n\nAcknowledge this protocol only with <agent_final>BRIDGE_READY</agent_final>. Do not request a tool yet.`);
    const acknowledgement = await this.waitForResponse();
    if (!acknowledgement.includes('BRIDGE_READY')) {
      throw new Error('Chat did not acknowledge the bridge protocol. Verify provider selectors and model instructions.');
    }
  }

  async send(text: string): Promise<void> {
    const page = this.requirePage();
    const resolver = new LocatorResolver(page);
    const composer = await resolver.firstVisible(this.config.composer, 5_000);
    if (!composer) throw new Error('Unable to find chat composer. Sign in first or adjust provider composer locators.');

    // Baseline known assistant messages before submission.
    this.responseBaselineCount = await this.assistantCount();
    this.responseBaselineBody = await page.locator('body').innerText().catch(() => '');
    this.lastSentText = text;

    await setComposerText(composer, text);
    const send = await resolver.firstVisible(this.config.send, 700);
    if (send) {
      await send.click();
    } else {
      await composer.press('Enter');
    }

    // Let the UI commit the user message so generic body-delta mode does not confuse it with the answer.
    await page.waitForTimeout(150);
    this.responseBaselineBody = await page.locator('body').innerText().catch(() => this.responseBaselineBody);
  }

  async waitForResponse(): Promise<string> {
    const page = this.requirePage();
    const timeoutMs = this.config.timeouts.responseMs;
    const deadline = Date.now() + timeoutMs;

    if (this.config.assistantMessages.length > 0) {
      while (Date.now() < deadline) {
        const count = await this.assistantCount();
        if (count > this.responseBaselineCount) {
          const text = await this.lastAssistantText();
          if (text) return await this.waitForStableAssistant(text, deadline);
        }
        await page.waitForTimeout(250);
      }
      throw new Error(`Timed out waiting for assistant response after ${timeoutMs} ms`);
    }

    // Universal fallback: observe body changes, then return stable appended text.
    let last = '';
    let stableSince = 0;
    while (Date.now() < deadline) {
      const body = await page.locator('body').innerText().catch(() => '');
      const delta = extractBodyDelta(this.responseBaselineBody, body, this.lastSentText);
      if (delta.trim()) {
        if (delta === last) {
          if (stableSince === 0) stableSince = Date.now();
          if (Date.now() - stableSince >= this.config.timeouts.stableMs && !(await this.isGenerating())) {
            return delta.trim();
          }
        } else {
          last = delta;
          stableSince = Date.now();
        }
      }
      await page.waitForTimeout(250);
    }
    throw new Error(`Timed out waiting for generic chat response after ${timeoutMs} ms`);
  }

  async close(): Promise<void> {
    if (this.config.cdpUrl && this.browser) {
      // Playwright connectOverCDP() may send Browser.close if Browser.close() is used.
      // Disconnect the underlying transport instead so an attached daily-driver Chrome stays alive.
      const internal = this.browser as unknown as { _connection?: { close(): Promise<void> | void } };
      await internal._connection?.close();
    } else {
      await this.context?.close();
    }
    this.browser = undefined;
    this.context = undefined;
    this.page = undefined;
  }

  private async waitForComposer(): Promise<void> {
    const resolver = new LocatorResolver(this.requirePage());
    const composer = await resolver.firstVisible(this.config.composer, 15_000);
    if (!composer) {
      throw new Error('Chat composer not found. The site may require authentication or a provider manifest update.');
    }
  }

  private async assistantCount(): Promise<number> {
    if (this.config.assistantMessages.length === 0) return 0;
    const page = this.requirePage();
    for (const config of this.config.assistantMessages) {
      const locator = new LocatorResolver(page).build(config);
      const count = await locator.count().catch(() => 0);
      if (count > 0) return count;
    }
    return 0;
  }

  private async lastAssistantText(): Promise<string> {
    const page = this.requirePage();
    for (const config of this.config.assistantMessages) {
      const locator = new LocatorResolver(page).build(config);
      const count = await locator.count().catch(() => 0);
      if (count > this.responseBaselineCount) {
        return (await locator.last().innerText().catch(() => '')).trim();
      }
    }
    return '';
  }

  private async waitForStableAssistant(initial: string, deadline: number): Promise<string> {
    const page = this.requirePage();
    let last = initial;
    let stableSince = Date.now();
    while (Date.now() < deadline) {
      const current = await this.lastAssistantText();
      if (current && current !== last) {
        last = current;
        stableSince = Date.now();
      } else if (current && Date.now() - stableSince >= this.config.timeouts.stableMs && !(await this.isGenerating())) {
        return current;
      }
      await page.waitForTimeout(250);
    }
    if (last) return last;
    throw new Error('Assistant response never became stable');
  }

  private async isGenerating(): Promise<boolean> {
    if (this.config.generationIndicators.length === 0) return false;
    const resolver = new LocatorResolver(this.requirePage());
    return (await resolver.firstVisible(this.config.generationIndicators, 100)) !== null;
  }

  private requirePage(): Page {
    if (!this.page) throw new Error('Browser provider is not open');
    return this.page;
  }
}

async function setComposerText(composer: Locator, text: string): Promise<void> {
  try {
    await composer.fill(text);
    return;
  } catch {
    await composer.click();
    const selectAll = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';
    await composer.press(selectAll).catch(() => undefined);
    await composer.press('Backspace').catch(() => undefined);
    await composer.pressSequentially(text, { delay: 1 });
  }
}

function extractBodyDelta(before: string, after: string, sentText: string): string {
  if (!after) return '';
  if (!before) return after.replace(sentText, '');
  let i = 0;
  const max = Math.min(before.length, after.length);
  while (i < max && before[i] === after[i]) i += 1;
  let delta = after.slice(i);
  if (sentText && delta.startsWith(sentText)) delta = delta.slice(sentText.length);
  return delta.trim();
}

function safeHost(value: string): string {
  try { return new URL(value).host; } catch { return ''; }
}
