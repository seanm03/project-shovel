import { expect, test } from '@playwright/test';
import {
  expectNetworkClean,
  expectNoCspViolations,
  installCspMonitor,
  monitorNetwork,
} from '../helpers/a11y';
import { cleanupLargeFixtures, largeFixturePath } from '../helpers/fixtures';

const basePath = process.env.VITE_BASE_PATH || '/';
const fakeMode = process.env.VITE_CORE_MODE === 'fake';

interface WindowWithLongTasks extends Window {
  __longTasks?: number[];
}

async function installLongTaskObserver(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    const target = window as WindowWithLongTasks;
    target.__longTasks = [];
    if (typeof PerformanceObserver === 'undefined') {
      return;
    }
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          target.__longTasks?.push(entry.duration);
        }
      });
      observer.observe({ type: 'longtask', buffered: true });
    } catch {
      // The longtask entry type is not supported by every engine.
    }
  });
}

async function maxLongTask(page: import('@playwright/test').Page): Promise<number> {
  const durations = await page.evaluate(() => (window as WindowWithLongTasks).__longTasks ?? []);
  return durations.length === 0 ? 0 : Math.max(...durations);
}

test.afterEach(() => {
  cleanupLargeFixtures();
});

test.describe('Worker offload for large watchlists', () => {
  test.skip(fakeMode, 'Worker offload is exercised with the real WASM build.');

  test('offloads a 10k-row random pick without long main-thread tasks', async ({ page }) => {
    test.setTimeout(120_000);
    await installLongTaskObserver(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    const workers: string[] = [];
    page.on('worker', (worker) => workers.push(worker.url()));

    await page.goto('random/');
    const started = Date.now();
    await page.setInputFiles('#random-watchlist-file', largeFixturePath(10_000));
    await expect(
      page.locator('.stats-summary').filter({ hasText: 'Found 10000 film(s)' }),
    ).toBeVisible({ timeout: 60_000 });
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1, { timeout: 30_000 });
    const elapsed = Date.now() - started;

    expect(workers.length).toBeGreaterThan(0);
    expect(workers[0]).toContain(`${basePath}assets/wasm-worker-`);
    expect(await maxLongTask(page)).toBeLessThanOrEqual(250);
    expect(elapsed).toBeLessThanOrEqual(10_000);
    await expectNoCspViolations(page);
    expectNetworkClean(monitor, { origin: new URL(page.url()).origin, basePath });
  });

  test('offloads a 50k-row group comparison without long main-thread tasks', async ({ page }) => {
    test.setTimeout(180_000);
    await installLongTaskObserver(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    const workers: string[] = [];
    page.on('worker', (worker) => workers.push(worker.url()));

    await page.goto('group/');
    const started = Date.now();
    await page.setInputFiles(
      '#group-multi-files',
      Array.from({ length: 5 }, (_, index) => largeFixturePath(10_000, `group${index}`)),
    );
    await expect(page.locator('.stats-summary').filter({ hasText: 'Found 10000 film(s)' })).toHaveCount(5, {
      timeout: 90_000,
    });
    await expect(page.locator('#compare-button')).toBeEnabled({ timeout: 30_000 });
    await page.locator('#compare-button').click();
    await expect(page.locator('section.results')).toBeVisible({ timeout: 60_000 });
    const elapsed = Date.now() - started;

    expect(workers.length).toBeGreaterThan(0);
    expect(workers[0]).toContain(`${basePath}assets/wasm-worker-`);
    expect(await maxLongTask(page)).toBeLessThanOrEqual(250);
    expect(elapsed).toBeLessThanOrEqual(30_000);
    await expectNoCspViolations(page);
    expectNetworkClean(monitor, { origin: new URL(page.url()).origin, basePath });
  });
});
