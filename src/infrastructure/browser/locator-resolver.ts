import type { Locator, Page } from 'playwright';
import type { LocatorConfig } from '../../domain/provider-config.js';

export interface ResolvedLocator {
  locator: Locator;
  config: LocatorConfig;
  priority: number;
}

function locatorPriority(kind: LocatorConfig['kind']): number {
  switch (kind) {
    case 'testId': return 100;
    case 'role': return 90;
    case 'label': return 80;
    case 'placeholder': return 70;
    case 'text': return 60;
    case 'css': return 40;
    default: throw new Error(`Unsupported locator kind: ${String(kind)}`);
  }
}

export class LocatorResolver {
  constructor(private readonly page: Page) {}

  build(config: LocatorConfig): Locator {
    switch (config.kind) {
      case 'testId': {
        if (!config.value) throw new Error('testId locator requires value');
        if (!config.attribute || config.attribute.toLowerCase() === 'data-testid') {
          return this.page.getByTestId(config.value);
        }
        const attribute = validateDataAttribute(config.attribute);
        return this.page.locator(`[${attribute}="${escapeCssString(config.value)}"]`);
      }
      case 'css':
        if (!config.value) throw new Error('CSS locator requires value');
        return this.page.locator(config.value);
      case 'text':
        if (!config.value) throw new Error('Text locator requires value');
        return this.page.getByText(config.value, { exact: false });
      case 'placeholder':
        if (!config.value) throw new Error('Placeholder locator requires value');
        return this.page.getByPlaceholder(config.value, { exact: false });
      case 'label':
        if (!config.value) throw new Error('Label locator requires value');
        return this.page.getByLabel(config.value, { exact: false });
      case 'role': {
        if (!config.role) throw new Error('Role locator requires role');
        const name = config.namePattern ? new RegExp(config.namePattern, 'i') : undefined;
        return this.page.getByRole(config.role as Parameters<Page['getByRole']>[0], name ? { name } : undefined);
      }
    }
    throw new Error(`Unsupported locator kind: ${String((config as { kind?: unknown }).kind)}`);
  }

  async firstVisible(configs: LocatorConfig[], timeoutMs = 2_500): Promise<Locator | null> {
    return (await this.firstVisibleDetailed(configs, timeoutMs))?.locator ?? null;
  }

  async firstVisibleDetailed(configs: LocatorConfig[], timeoutMs = 2_500): Promise<ResolvedLocator | null> {
    const ranked = configs
      .map((config, index) => ({ config, index, priority: locatorPriority(config.kind) }))
      .sort((a, b) => b.priority - a.priority || a.index - b.index);

    for (const candidate of ranked) {
      const locator = this.build(candidate.config).last();
      try {
        await locator.waitFor({ state: 'visible', timeout: timeoutMs });
        return { locator, config: candidate.config, priority: candidate.priority };
      } catch {
        // Try the next independent locator contract.
      }
    }
    return null;
  }
}

function validateDataAttribute(value: string): string {
  if (!/^data-[a-z0-9_-]+$/i.test(value)) {
    throw new Error(`Unsafe test-id attribute: ${value}`);
  }
  return value;
}

function escapeCssString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}
