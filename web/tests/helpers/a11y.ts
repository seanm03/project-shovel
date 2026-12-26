import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { AXE_OPTIONS, AXE_TAGS } from './axe-options';

export { AXE_OPTIONS, AXE_TAGS };

export const CSP_CONTENT =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: https://image.tmdb.org; font-src 'self'; connect-src 'self' https://api.themoviedb.org; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests";

interface CspViolation {
  directive: string;
  blockedUri: string;
}

interface WindowWithCsp extends Window {
  __cspViolations?: CspViolation[];
  __cspMonitorInstalled?: boolean;
}

export async function expectAxeClean(page: Page) {
  await page.evaluate(async () => {
    const finiteAnimations = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return timing?.iterations !== Infinity && timing?.endTime !== Infinity;
    });
    await Promise.race([
      Promise.all(finiteAnimations.map((animation) => animation.finished.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
  });
  const results = await new AxeBuilder({ page }).options(AXE_OPTIONS).analyze();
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
    target.__cspMonitorInstalled = true;
    document.addEventListener('securitypolicyviolation', (event) => {
      target.__cspViolations?.push({
        directive: event.violatedDirective,
        blockedUri: event.blockedURI,
      });
    });
  });
}

export async function expectNoCspViolations(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => (window as WindowWithCsp).__cspMonitorInstalled === true))
    .toBe(true);
  const violations = await page.evaluate(
    () => (window as WindowWithCsp).__cspViolations ?? [],
  );
  expect(violations, `CSP violations: ${JSON.stringify(violations)}`).toEqual([]);
}

export async function expectCspMeta(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const metas = Array.from(
      document.querySelectorAll<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]'),
    );
    if (metas.length !== 1) {
      return { count: metas.length, content: '', beforeAssets: false };
    }
    const meta = metas[0];
    const firstAsset = document.querySelector('head script, head style, head link[rel="stylesheet"]');
    const beforeAssets =
      !firstAsset ||
      Boolean(meta.compareDocumentPosition(firstAsset) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { count: metas.length, content: meta.getAttribute('content') ?? '', beforeAssets };
  });
  expect(result.count).toBe(1);
  expect(result.content).toBe(CSP_CONTENT);
  expect(result.beforeAssets).toBe(true);
}

export interface NetworkMonitor {
  requests: string[];
  failed: string[];
  badStatuses: string[];
}

export function monitorNetwork(page: Page): NetworkMonitor {
  const monitor: NetworkMonitor = { requests: [], failed: [], badStatuses: [] };
  page.on('request', (request) => {
    monitor.requests.push(request.url());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      monitor.badStatuses.push(`${response.status()} ${response.url()}`);
    }
  });
  page.on('requestfailed', (request) => {
    monitor.failed.push(`${request.url()} (${request.failure()?.errorText ?? 'failed'})`);
  });
  return monitor;
}

export function expectNetworkClean(
  monitor: NetworkMonitor,
  expected: { origin?: string; basePath?: string; allowOrigins?: string[] } = {},
): void {
  const allowedOrigins = [expected.origin, ...(expected.allowOrigins ?? [])].filter(
    (value): value is string => Boolean(value),
  );
  const thirdParty: string[] = [];
  const outsideBase: string[] = [];
  for (const url of monitor.requests) {
    if (url.startsWith('data:') || url.startsWith('blob:')) {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      thirdParty.push(url);
      continue;
    }
    if (allowedOrigins.length > 0 && !allowedOrigins.includes(parsed.origin)) {
      thirdParty.push(url);
    }
    if (
      expected.basePath &&
      expected.basePath !== '/' &&
      parsed.origin === expected.origin &&
      !parsed.pathname.startsWith(expected.basePath) &&
      parsed.pathname !== '/favicon.ico'
    ) {
      outsideBase.push(url);
    }
  }
  expect(thirdParty, `third-party requests: ${thirdParty.join(', ')}`).toEqual([]);
  expect(outsideBase, `requests outside base path: ${outsideBase.join(', ')}`).toEqual([]);
  expect(monitor.failed, `failed requests: ${monitor.failed.join(', ')}`).toEqual([]);
  expect(monitor.badStatuses, `HTTP error responses: ${monitor.badStatuses.join(', ')}`).toEqual([]);
  expect(monitor.requests.length).toBeGreaterThan(0);
}

export async function expectStylesheetsSelfHosted(page: Page): Promise<void> {
  const cssText = await page.evaluate(async () => {
    const hrefs = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .map((link) => link.getAttribute('href'))
      .filter((href): href is string => Boolean(href));
    return (
      await Promise.all(hrefs.map(async (href) => (await fetch(href)).text()))
    ).join('\n');
  });
  expect(cssText).not.toContain('data:font/');
  expect(cssText).not.toContain('fonts.googleapis');
  expect(cssText).not.toContain('fonts.gstatic');
}

export async function expectFontsLoaded(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => ({
    archivo: document.fonts.check('16px "Archivo Variable"'),
    dmSans: document.fonts.check('16px "DM Sans Variable"'),
    jetbrains: document.fonts.check('16px "JetBrains Mono Variable"'),
  }));
  expect(loaded).toEqual({ archivo: true, dmSans: true, jetbrains: true });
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
  const statuses = page.locator('[role="status"]');
  await expect(statuses).toHaveCount(1);
  await expect(page.locator('[role="status"] .error-summary')).toHaveCount(0);
  await expect(page.locator('[role="status"] [role="alert"]')).toHaveCount(0);
  expect(await page.locator('[role="alert"]').count()).toBeLessThanOrEqual(1);
  const rendered = await statuses.evaluate((element) => {
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
  expect(rendered).toBe(true);
}

export async function expectNoErrorEcho(page: Page): Promise<void> {
  const alertTexts = await page
    .locator('[role="alert"]')
    .allTextContents()
    .then((texts) => texts.map((text) => text.trim()).filter(Boolean));
  const statusText = (await page.locator('[role="status"]').textContent())?.trim() ?? '';
  for (const text of alertTexts) {
    expect(statusText.includes(text)).toBe(false);
  }
  const duplicateIds = await page.evaluate(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const element of Array.from(document.querySelectorAll('[id]'))) {
      if (seen.has(element.id)) {
        duplicates.add(element.id);
      }
      seen.add(element.id);
    }
    return [...duplicates];
  });
  expect(duplicateIds, `duplicate ids: ${duplicateIds.join(', ')}`).toEqual([]);
}

export async function expectLandmarks(page: Page, navName = 'Tools'): Promise<void> {
  await expect(page.getByRole('banner')).toHaveCount(1);
  await expect(page.getByRole('navigation', { name: navName })).toHaveCount(1);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('contentinfo')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await page.locator('body').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
}

export async function expectSingleMainHeading(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.locator('main')).toHaveCount(1);
}
