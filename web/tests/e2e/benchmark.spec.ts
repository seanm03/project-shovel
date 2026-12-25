import { expect, test } from '@playwright/test';
import { generateCsv } from '../helpers/csv';
import { csvPayload } from '../helpers/fixtures';

const runBenchmark = process.env.RUN_GROUP_BENCHMARK === '1';
const sizes = [1_000, 2_500, 5_000, 10_000];

interface WindowWithLongTasks extends Window {
  __benchmarkLongTasks?: number[];
}

async function measureScrollP95(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(async () => {
    const scroller = document.querySelector<HTMLElement>('.table-scroll');
    if (!scroller) {
      return 0;
    }
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const deltas: number[] = [];
    let previous = performance.now();
    for (let step = 1; step <= 30; step += 1) {
      scroller.scrollTop = Math.round((maxScroll * step) / 30);
      const delta = await new Promise<number>((resolve) => {
        requestAnimationFrame((timestamp) => {
          resolve(timestamp - previous);
          previous = timestamp;
        });
      });
      deltas.push(delta);
    }
    deltas.sort((a, b) => a - b);
    return deltas[Math.min(deltas.length - 1, Math.ceil(deltas.length * 0.95) - 1)] ?? 0;
  });
}

test.describe('Group table benchmark', () => {
  test.skip(!runBenchmark, 'Set RUN_GROUP_BENCHMARK=1 to run the large-table benchmark.');

  test('measures large group comparisons and records monogram decision inputs', async ({
    page,
    viewport,
  }) => {
    test.setTimeout(300_000);
    const results: Array<Record<string, number>> = [];
    for (const rowCount of sizes) {
      await page.addInitScript(() => {
        const target = window as WindowWithLongTasks;
        target.__benchmarkLongTasks = [];
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              target.__benchmarkLongTasks?.push(entry.duration);
            }
          }).observe({ type: 'longtask', buffered: true });
        } catch {
          // longtask entries are unavailable in some engines.
        }
      });
      await page.goto('group/');
      const csv = generateCsv(rowCount);
      await page.setInputFiles('#group-multi-files', [
        csvPayload(csv, 'watchlist-a.csv'),
        csvPayload(csv, 'watchlist-b.csv'),
      ]);
      await expect(page.locator('#compare-button')).toBeEnabled({ timeout: 60_000 });
      const started = Date.now();
      await page.locator('#compare-button').click();
      await expect(page.locator('table')).toBeVisible({ timeout: 120_000 });
      const compareMs = Date.now() - started;
      const metrics = await page.evaluate(() => {
        const target = window as WindowWithLongTasks;
        const longTasks = target.__benchmarkLongTasks ?? [];
        return {
          longTaskCount: longTasks.length,
          maxLongTaskMs: longTasks.length === 0 ? 0 : Math.max(...longTasks),
          rows: document.querySelectorAll('tbody tr').length,
          nodes: document.querySelectorAll('*').length,
          monograms: document.querySelectorAll('.film-monogram').length,
          pagination: document.querySelectorAll('.ps-pagination').length,
        };
      });
      const scrollP95Ms = await measureScrollP95(page);
      const entry = {
        rowCount,
        viewportWidth: viewport?.width ?? 0,
        compareMs,
        scrollP95Ms: Number(scrollP95Ms.toFixed(2)),
        ...metrics,
      };
      results.push(entry);
      console.log(`[group-benchmark] ${JSON.stringify(entry)}`);
    }
    test.info().annotations.push({
      type: 'group-benchmark',
      description: JSON.stringify(results),
    });
    for (const entry of results) {
      const expectedRows = entry.rowCount > 1000 ? 500 : entry.rowCount;
      expect(entry.rows).toBe(expectedRows);
      if (entry.rowCount > 1000) {
        expect(entry.monograms).toBe(expectedRows);
        expect(entry.pagination).toBe(1);
      } else {
        expect(entry.monograms).toBe(0);
        expect(entry.pagination).toBe(0);
      }
    }
  });
});
