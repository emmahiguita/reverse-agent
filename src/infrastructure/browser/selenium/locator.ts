import { By, type WebDriver, type WebElement } from 'selenium-webdriver';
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

export async function findElements(driver: WebDriver, config: LocatorConfig): Promise<WebElement[]> {
  switch (config.kind) {
    case 'testId': {
      const attr = config.attribute ?? 'data-testid';
      return driver.findElements(By.css(`[${attr}="${cssEscape(config.value!)}"]`));
    }
    case 'css':
      return driver.findElements(By.css(config.value!));
    case 'placeholder':
      return driver.findElements(By.css(`[placeholder*="${cssEscape(config.value!)}"]`));
    case 'role': {
      const elements = await driver.findElements(By.css(`[role="${cssEscape(config.role!)}"]`));
      if (!config.namePattern) return elements;
      const regex = new RegExp(config.namePattern, 'i');
      const filtered: WebElement[] = [];
      for (const element of elements) {
        const label = (await element.getAttribute('aria-label')) ?? '';
        const text = await element.getText().catch(() => '');
        if (regex.test(label) || regex.test(text)) {
          filtered.push(element);
        }
      }
      return filtered;
    }
    case 'text':
      return driver.findElements(By.xpath(`//*[contains(normalize-space(.), ${xpathLiteral(config.value!)})]`));
    case 'label':
      return driver.findElements(By.css(`[aria-label*="${cssEscape(config.value!)}"]`));
  }
}

function cssEscape(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function xpathLiteral(value: string): string {
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"')) return `"${value}"`;
  const parts = value.split("'");
  return `concat(${parts.map((part, index) => `${index ? `"'",` : ''}'${part}'`).join(',')})`;
}
