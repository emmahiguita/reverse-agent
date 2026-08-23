import type { ChatProvider } from '../../domain/interfaces.js';
import type { BrowserSession } from '../../domain/browser.js';
import type { ProviderConfig } from '../../domain/provider-config.js';
import type { BrowserConnectionConfig } from '../../domain/browser-config.js';
import { BrowserManager } from './browser-manager.js';

export interface LocatorDiagnostics {
  url: string;
  composerFound: boolean;
  sendFound: boolean;
  assistantMessagesCount: number;
  generationIndicatorsFound: boolean;
  discoveredAttributes: Array<{ attribute: string; value: string; tag: string }>;
}

export class BrowserChatProvider implements ChatProvider {
  private session: BrowserSession | null = null;
  private readonly manager: BrowserManager;
  private lastBaselineBody = '';

  constructor(
    private readonly providerConfig: ProviderConfig,
    private readonly browserConfig?: BrowserConnectionConfig,
    existingSession?: BrowserSession,
    manager?: BrowserManager
  ) {
    this.session = existingSession ?? null;
    this.manager = manager ?? new BrowserManager();
  }

  async open(): Promise<void> {
    if (!this.session) {
      if (!this.browserConfig) {
        throw new Error(`Cannot open browser without browserConfig for provider ${this.providerConfig.name}`);
      }
      this.session = await this.manager.connect(this.browserConfig);
    }

    await this.session.selectTab(
      this.providerConfig.tab,
      this.providerConfig.url
    );
    this.lastBaselineBody = await this.session.bodyText().catch(() => '');
  }

  async bootstrap(systemContract: string): Promise<void> {
    const bootstrapPrompt = [
      'SYSTEM INSTRUCTION / TOOL EXECUTION PROTOCOL:',
      systemContract,
      '',
      'Acknowledge this protocol by responding with exactly:',
      '<agent_final>BRIDGE_READY</agent_final>'
    ].join('\n');

    await this.send(bootstrapPrompt);
    const response = await this.waitForResponse();
    if (!response.includes('BRIDGE_READY')) {
      throw new Error(`Provider failed protocol bootstrap handshake. Response was: ${response.slice(0, 300)}`);
    }
  }

  async send(text: string): Promise<void> {
    if (!this.session) throw new Error('Browser session not initialized. Call open() first.');

    const composer = await this.session.firstVisible(
      this.providerConfig.composer,
      this.providerConfig.timeouts.navigationMs
    );
    if (!composer) {
      throw new Error(`Could not find chat composer for provider ${this.providerConfig.name}`);
    }

    await composer.fill(text);

    const sendButton = await this.session.firstVisible(this.providerConfig.send, 1000);
    if (sendButton) {
      await sendButton.click();
    } else {
      await composer.press('Enter');
    }

    // Small delay to allow generation to start
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  async waitForResponse(): Promise<string> {
    if (!this.session) throw new Error('Browser session not initialized.');

    const start = Date.now();
    const timeout = this.providerConfig.timeouts.responseMs;
    const stableDuration = this.providerConfig.timeouts.stableMs;

    let sawGenerating = false;
    let lastContent = '';
    let stableSince = 0;

    while (Date.now() - start < timeout) {
      const isGenerating = await this.session.anyVisible(this.providerConfig.generationIndicators, 200);
      if (isGenerating) {
        sawGenerating = true;
        stableSince = 0;
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }

      let current = '';
      if (this.providerConfig.responseStrategy === 'body-delta') {
        const fullBody = await this.session.bodyText();
        current = fullBody.slice(this.lastBaselineBody.length).trim();
      } else {
        current = await this.session.lastText(this.providerConfig.assistantMessages);
      }

      if (current.length > 0) {
        if (current === lastContent) {
          if (stableSince === 0) stableSince = Date.now();
          if (Date.now() - stableSince >= stableDuration) {
            this.lastBaselineBody = await this.session.bodyText().catch(() => '');
            return current;
          }
        } else {
          lastContent = current;
          stableSince = Date.now();
        }
      } else if (sawGenerating) {
        // Generation finished, retry briefly to read text
        await new Promise((resolve) => setTimeout(resolve, 400));
      }

      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    throw new Error(`Timed out waiting for response from provider ${this.providerConfig.name} (${timeout}ms)`);
  }

  async diagnoseLocators(): Promise<LocatorDiagnostics> {
    await this.open();
    if (!this.session) throw new Error('Browser session not initialized.');

    const url = await this.session.currentUrl();
    const composerFound = (await this.session.firstVisible(this.providerConfig.composer, 2000)) !== null;
    const sendFound = (await this.session.firstVisible(this.providerConfig.send, 1000)) !== null;
    const assistantMessagesCount = await this.session.count(this.providerConfig.assistantMessages);
    const generationIndicatorsFound = await this.session.anyVisible(this.providerConfig.generationIndicators, 1000);
    const discoveredAttributes = await this.session.discoverTestingAttributes(200);

    return {
      url,
      composerFound,
      sendFound,
      assistantMessagesCount,
      generationIndicatorsFound,
      discoveredAttributes
    };
  }

  async close(): Promise<void> {
    if (this.session) {
      await this.session.close().catch(() => undefined);
      this.session = null;
    }
  }
}
