import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { expectNetworkClean, monitorNetwork } from '../helpers/a11y';
import { generateCsv } from '../helpers/csv';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';

const basePath = process.env.VITE_BASE_PATH || '/';

function downloadText(path: string | null): string {
  expect(path).not.toBeNull();
  return readFileSync(path as string, 'utf8');
}

test.describe('Results CSV export', () => {
  test('exports random picks with formula-mitigated cells and a fixed filename', async ({ page }) => {
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expect(page.locator('#export-random-csv')).toHaveCount(0);
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('formula_injection_titles.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#sample-count').fill('5');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(5);

    const exportButton = page.locator('#export-random-csv');
    await expect(exportButton).toBeVisible();
    await expect(exportButton).toHaveAccessibleDescription(/formula/i);
    const downloadPromise = page.waitForEvent('download');
    await exportButton.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('project-shovel-random-picks.csv');
    const csv = downloadText(await download.path());
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Title,Year,Letterboxd URI');
    expect(lines).toHaveLength(7);
    const titles = await page
      .locator('.result-card h3 [dir="auto"]')
      .allTextContents();
    for (let index = 0; index < 5; index += 1) {
      const line = lines[index + 1];
      expect(line.startsWith('"\t')).toBe(true);
      expect(line).toContain(titles[index].replace(/"/g, '""'));
      expect(line.endsWith('"')).toBe(true);
    }
    await expect(page.getByRole('status')).toHaveText(
      'Exported 5 film(s) to project-shovel-random-picks.csv.',
    );
    await expect(exportButton).toBeFocused();
    expectNetworkClean(monitor, { origin: new URL(page.url()).origin, basePath });
  });

  test('exports group matches in the visible sort order with overlap and participants', async ({
    page,
  }) => {
    const monitor = monitorNetwork(page);
    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('formula_injection_titles.csv', 'watchlist-a.csv'),
      watchlistPayload('formula_injection_titles.csv', 'watchlist-b.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();

    await page.getByRole('button', { name: /^Film/ }).click();
    await expect(page.locator('thead th').nth(0)).toHaveAttribute('aria-sort', 'ascending');
    const visibleTitles = await page
      .locator('tbody td:first-child .ps-film-cell__title [dir="auto"]')
      .allTextContents();
    expect(visibleTitles).toHaveLength(5);

    const exportButton = page.locator('#export-group-csv');
    await expect(exportButton).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await exportButton.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('project-shovel-group-common-films.csv');
    const csv = downloadText(await download.path());
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Title,Year,Letterboxd URI,Overlap Count,Participants');
    expect(lines).toHaveLength(7);
    for (let index = 0; index < 5; index += 1) {
      const line = lines[index + 1];
      expect(line.startsWith('"\t')).toBe(true);
      expect(line).toContain(visibleTitles[index].replace(/"/g, '""'));
      expect(line).toContain('","2","watchlist-a; watchlist-b"');
    }
    await expect(page.getByRole('status')).toHaveText(
      'Exported 5 film(s) to project-shovel-group-common-films.csv.',
    );
    await expect(exportButton).toBeFocused();
    expectNetworkClean(monitor, { origin: new URL(page.url()).origin, basePath });
  });

  test('exports every row from a paginated group result table', async ({ page }) => {
    await page.goto('group/');
    const largeCsv = generateCsv(1200);
    await page.setInputFiles('#group-multi-files', [
      csvPayload(largeCsv, 'watchlist-a.csv'),
      csvPayload(largeCsv, 'watchlist-b.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled({ timeout: 30_000 });
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(500);
    await expect(page.locator('.ps-pagination__status')).toContainText('Page 1 of 3');

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export-group-csv').click();
    const download = await downloadPromise;
    const lines = downloadText(await download.path())
      .split('\r\n')
      .filter((line) => line !== '');
    expect(lines).toHaveLength(1201);
    expect(lines[0]).toBe('Title,Year,Letterboxd URI,Overlap Count,Participants');
    expect(lines.some((line) => line.includes('"Synthetic Film 0"'))).toBe(true);
    expect(lines.some((line) => line.includes('"Synthetic Film 1199"'))).toBe(true);
    await expect(page.getByRole('status')).toHaveText(
      'Exported 1200 film(s) to project-shovel-group-common-films.csv.',
    );
  });
});
