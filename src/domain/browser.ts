import type { LocatorConfig } from './provider-config.js';

export interface BrowserTabMatch {
  urlPattern?: string | undefined;
  titlePattern?: string | undefined;
  openIfMissing?: boolean | undefined;
}

export interface TestingAttribute {
  attribute: string;
  value: string;
  tag: string;
}

export interface BrowserElement {
  fill(text: string): Promise<void>;
  click(): Promise<void>;
  press(key: string): Promise<void>;
  innerText(): Promise<string>;
}

export interface BrowserSession {
  readonly connectionId: string;
  currentUrl(): Promise<string>;
  goto(url: string): Promise<void>;
  selectTab(match: BrowserTabMatch, fallbackUrl: string): Promise<void>;
  firstVisible(configs: LocatorConfig[], timeoutMs?: number): Promise<BrowserElement | null>;
  count(configs: LocatorConfig[]): Promise<number>;
  lastText(configs: LocatorConfig[]): Promise<string>;
  bodyText(): Promise<string>;
  anyVisible(configs: LocatorConfig[], timeoutMs?: number): Promise<boolean>;
  discoverTestingAttributes(limit?: number): Promise<TestingAttribute[]>;
  close(): Promise<void>;
}

export interface BrowserDriver<TConfig = unknown> {
  connect(config: TConfig): Promise<BrowserSession>;
}
