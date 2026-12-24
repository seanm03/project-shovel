import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

interface CspViolation {
  directive: string;
  blockedUri: string;
}

interface WindowWithCsp extends Window {
  __cspViolations?: CspViolation[];
}

export async function expectAxeClean(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(AXE_TAGS)
    .options({ rules: { 'target-size': { enabled: true } } })
    .analyze();
  expect(
    results.violations,
    `axe violations: ${JSON.stringify(results.violations, null, 2)}`,
  ).toEqual([]);
  return results.incomplete;
}

export async function installCspMonitor(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const target = window as WindowWithCsp;
    target.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      target.__cspViolations?.push({
        directive: event.violatedDirective,
        blockedUri: event.blockedURI,
      });
    });
  });
}

export async function expectNoCspViolations(page: Page): Promise<void> {
  const violations = await page.evaluate(
    () => (window as WindowWithCsp).__cspViolations ?? [],
  );
  expect(violations, `CSP violations: ${JSON.stringify(violations)}`).toEqual([]);
}

export interface NetworkMonitor {
  requests: string[];
  thirdParty: string[];
  failed: string[];
}

export function monitorNetwork(page: Page, origin: string): NetworkMonitor {
  const monitor: NetworkMonitor = { requests: [], thirdParty: [], failed: [] };
  page.on('request', (request) => {
    const url = request.url();
    monitor.requests.push(url);
    if (url.startsWith('data:') || url.startsWith('blob:')) {
      return;
    }
    try {
      if (new URL(url).origin !== origin) {
        monitor.thirdParty.push(url);
      }
    } catch {
      monitor.thirdParty.push(url);
    }
  });
  page.on('requestfailed', (request) => {
    monitor.failed.push(`${request.url()} (${request.failure()?.errorText ?? 'failed'})`);
  });
  return monitor;
}

export function expectNetworkClean(monitor: NetworkMonitor): void {
  expect(monitor.thirdParty, `third-party requests: ${monitor.thirdParty.join(', ')}`).toEqual([]);
  expect(monitor.failed, `failed requests: ${monitor.failed.join(', ')}`).toEqual([]);
  expect(monitor.requests.length).toBeGreaterThan(0);
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const sizes = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    sizes.scrollWidth,
    `page scrollWidth ${sizes.scrollWidth} exceeds viewport ${sizes.innerWidth}`,
  ).toBeLessThanOrEqual(sizes.innerWidth);
}

export async function expectSingleStatusRegion(page: Page): Promise<void> {
  const statuses = page.locator('.status-region[role="status"]');
  await expect(statuses).toHaveCount(1);
  const rendered = await statuses.evaluate((element) => {
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
  expect(rendered).toBe(true);
}

export async function expectSingleMainHeading(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.locator('main')).toHaveCount(1);
}
