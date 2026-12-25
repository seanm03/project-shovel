import { expect, test } from '@playwright/test';
import { watchlistPayload } from '../helpers/fixtures';

interface PerformanceWindow extends Window {
  __lcp?: Array<{ value: number; element: string; fontFamily: string }>;
  __cls?: number;
  __fontSwapCls?: number;
  __fontsReadyAt?: number;
}

async function installPerformanceObservers(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    const target = window as PerformanceWindow;
    target.__lcp = [];
    target.__cls = 0;
    target.__fontSwapCls = 0;
    document.addEventListener('DOMContentLoaded', () => {
      void document.fonts.ready.then(() => {
        target.__fontsReadyAt = performance.now();
      });
    });
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const lcp = entry as PerformanceEntry & { element?: Element };
          const element = lcp.element;
          target.__lcp?.push({
            value: lcp.startTime,
            element: element
              ? `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}`
              : 'unknown',
            fontFamily: element ? getComputedStyle(element).fontFamily : '',
          });
        }
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    } catch {
      // LCP observation is unavailable in some engines.
    }
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & {
            value: number;
            hadRecentInput?: boolean;
            sources?: Array<{ node?: Node | null }>;
          };
          if (shift.hadRecentInput) {
            continue;
          }
          target.__cls = (target.__cls ?? 0) + shift.value;
          const fontsReadyAt = target.__fontsReadyAt;
          const beforeFontsReady = fontsReadyAt === undefined || shift.startTime <= fontsReadyAt;
          const usesBundledFont = (shift.sources ?? []).some((source) => {
            const node = source.node;
            const element =
              node instanceof Element ? node : (node?.parentElement ?? null);
            return Boolean(element && /Variable/.test(getComputedStyle(element).fontFamily));
          });
          if (beforeFontsReady && usesBundledFont) {
            target.__fontSwapCls = (target.__fontSwapCls ?? 0) + shift.value;
          }
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch {
      // Layout shift observation is unavailable in some engines.
    }
  });
}

async function readMetrics(page: import('@playwright/test').Page) {
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  return page.evaluate(() => {
    const target = window as PerformanceWindow;
    const lcpEntries = target.__lcp ?? [];
    const last = lcpEntries.at(-1);
    const navigation = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined;
    return {
      viewportWidth: window.innerWidth,
      lcpMs: last?.value ?? 0,
      lcpElement: last?.element ?? 'unknown',
      lcpFontFamily: last?.fontFamily ?? '',
      cls: Number((target.__cls ?? 0).toFixed(4)),
      fontSwapCls: Number((target.__fontSwapCls ?? 0).toFixed(4)),
      fontsReadyMs: Number((target.__fontsReadyAt ?? 0).toFixed(1)),
      domContentLoadedMs: navigation?.domContentLoadedEventEnd ?? 0,
    };
  });
}

test.describe('LCP/CLS evidence', () => {
  test('records landing, Random, and Group paint and layout stability metrics', async ({ page }) => {
    const metrics: Record<string, unknown> = {};

    await installPerformanceObservers(page);
    await page.goto('./');
    metrics.landing = await readMetrics(page);

    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    metrics.random = await readMetrics(page);

    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    metrics.group = await readMetrics(page);

    test.info().annotations.push({ type: 'performance', description: JSON.stringify(metrics) });
    console.log(`[performance] ${JSON.stringify(metrics)}`);
    expect(metrics.landing).toBeDefined();
    expect(metrics.random).toBeDefined();
    expect(metrics.group).toBeDefined();
  });
});
