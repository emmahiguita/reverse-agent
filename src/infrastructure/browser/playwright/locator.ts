import type { Page, Locator } from 'playwright';
import type { LocatorConfig } from '../../../domain/provider-config.js';

export function priority(kind: LocatorConfig['kind']): number {
  switch (kind) {
    case 'testId': return 100;
    case 'role': return 90;
    case 'label': return 80;
    case 'placeholder': return 70;
    case 'text': return 60;
    case 'css': return 40;
  }
}

export function buildPlaywrightLocator(page: Page, config: LocatorConfig): Locator {
  switch (config.kind) {
    case 'testId': {
      const attribute = config.attribute ?? 'data-testid';
      if (attribute === 'data-testid') {
        return page.getByTestId(config.value!);
      }
      return page.locator(`[${attribute}="${cssEscape(config.value!)}"]`);
    }
    case 'css':
      return page.locator(config.value!);
    case 'placeholder':
      return page.getByPlaceholder(config.value!, { exact: false });
    case 'role': {
      const role = config.role as Parameters<Page['getByRole']>[0];
      return config.namePattern
        ? page.getByRole(role, { name: new RegExp(config.namePattern, 'i') })
        : page.getByRole(role);
    }
    case 'text':
      return page.getByText(config.value!, { exact: false });
    case 'label':
      return page.getByLabel(config.value!, { exact: false });
  }
}

function cssEscape(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}
