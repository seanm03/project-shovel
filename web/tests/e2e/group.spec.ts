import { expect, test } from '@playwright/test';
import { expectAxeClean } from '../helpers/a11y';
import { generateCsv } from '../helpers/csv';
import { csvPayload, fixturePath, watchlistPayload } from '../helpers/fixtures';
import { expectPosterTextInset } from '../helpers/poster';

test.describe('Group picker', () => {
  test('compares three watchlists, sorts the table, and reruns on threshold change', async ({ page }) => {
    await page.goto('group/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Group Watchlist Picker');

    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
      watchlistPayload('group_carol.csv', 'watchlist-carol.csv'),
    ]);
    await expect(page.locator('.stats-summary').filter({ hasText: 'Found 3 film(s)' })).toBeVisible();
    await expect(page.locator('#participant-label-1')).toHaveValue('watchlist-alice');
    await expect(page.locator('#compare-button')).toBeEnabled();

    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expect(page.locator('#overlap-results-heading')).toBeFocused();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await expect(page.locator('tbody tr').first()).toContainText('Charlie Meridian');

    await expect(page.locator('thead th').nth(2)).toHaveAttribute('aria-sort', 'descending');
    await page.getByRole('button', { name: /^Film/ }).click();
    await expect(page.locator('thead th').nth(0)).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.locator('tbody tr').first()).toContainText('Bravo Junction');

    const scrollRegion = page.locator('[role="region"][aria-label="Overlap results table"]');
    await expect(scrollRegion).toHaveAttribute('tabindex', '0');

    await page.locator('#overlap-threshold').fill('3');
    await page.locator('#overlap-threshold').blur();
    await expect(page.getByRole('heading', { name: /at least 3 of the 3 watchlists/ })).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(2);

    await expectAxeClean(page);
  });

  test('keeps thumbnail title inset inside the inner frame', async ({ page }) => {
    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
      watchlistPayload('group_carol.csv', 'watchlist-carol.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expectPosterTextInset(
      page.locator('table .film-poster[data-poster-variant="thumb"]').first(),
    );
  });

  test('supports adding and removing participants and gates renamed files', async ({ page }) => {
    await page.goto('group/');
    await page.setInputFiles('#participant-file-1', watchlistPayload('group_alice.csv', 'watchlist-alice.csv'));
    await page.setInputFiles('#participant-file-2', fixturePath('my-watchlist.csv'));
    await expect(page.locator('#participant-file-2-confirm')).toBeVisible();
    await expect(page.locator('#compare-button')).toBeDisabled();
    await page.locator('#participant-file-2-confirm').check();
    await expect(page.locator('#compare-button')).toBeEnabled();

    await page.locator('#add-participant-button').click();
    await expect(page.locator('#participant-label-3')).toBeFocused();
    await expect(page.locator('#remove-participant-3')).toBeEnabled();
    await page.locator('#remove-participant-3').click();
    await expect(page.locator('.participant-row')).toHaveCount(2);
  });

  test('supports a keyboard-only comparison flow', async ({ page }) => {
    await page.goto('group/');
    await page.setInputFiles('#participant-file-1', watchlistPayload('group_alice.csv', 'watchlist-alice.csv'));
    await page.setInputFiles('#participant-file-2', watchlistPayload('group_bob.csv', 'watchlist-bob.csv'));
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('table')).toBeVisible({ timeout: 15_000 });
  });

  test('shows distinct empty states for disjoint and empty watchlists', async ({ page }) => {
    await page.goto('group/');
    await page.setInputFiles('#participant-file-1', {
      name: 'watchlist-a.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'Date,Name,Year,Letterboxd URI\n2024-01-01,Only A,2000,https://boxd.it/oa01\n',
      ),
    });
    await page.setInputFiles('#participant-file-2', {
      name: 'watchlist-b.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'Date,Name,Year,Letterboxd URI\n2024-01-01,Only B,2001,https://boxd.it/ob02\n',
      ),
    });
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.getByText('No film appears in at least 2 of the 2 watchlists.')).toBeVisible();

    await page.locator('#participant-file-1').setInputFiles(watchlistPayload('group_one_empty.csv', 'watchlist-empty1.csv'));
    await page.locator('#participant-file-2').setInputFiles(watchlistPayload('group_one_empty.csv', 'watchlist-empty2.csv'));
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.getByText('These watchlists contain no films to compare.')).toBeVisible();
  });

  test('moves focus from error summary anchors and preserves sort and threshold focus on recompare', async ({
    page,
  }) => {
    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
      watchlistPayload('group_carol.csv', 'watchlist-carol.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();

    await page.getByRole('button', { name: /^Film/ }).click();
    await expect(page.locator('thead th').nth(0)).toHaveAttribute('aria-sort', 'ascending');

    const threshold = page.locator('#overlap-threshold');
    await threshold.focus();
    await threshold.evaluate((element) => {
      (element as HTMLInputElement).value = '3';
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect(
      page.getByRole('heading', { name: /at least 3 of the 3 watchlists/ }),
    ).toBeVisible();
    await expect(threshold).toBeFocused();
    await expect(page.locator('thead th').nth(0)).toHaveAttribute('aria-sort', 'ascending');

    await page.setInputFiles('#participant-file-1', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a csv'),
    });
    await expect(page.locator('.error-summary')).toBeVisible();
    await expect(page.getByRole('status')).toContainText(
      'Results cleared. Compare again to refresh.',
    );
    const link = page.locator('.error-summary a[href="#participant-file-1"]');
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.locator('#participant-file-1')).toBeFocused();
    await expectAxeClean(page);
  });

  test('clears results with a sticky notice when replacing a per-row file', async ({ page }) => {
    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();

    await page.locator('#participant-file-1').setInputFiles(
      watchlistPayload('group_carol.csv', 'watchlist-carol.csv'),
    );
    await expect(page.locator('table')).toHaveCount(0);
    await expect(page.getByRole('status')).toContainText('Loaded');
    await expect(page.getByRole('status')).toContainText(
      'Results cleared. Compare again to refresh.',
    );
    await expect(page.locator('ul.ps-who[aria-label="Participants"]')).toHaveCount(0);
  });

  test('paginates large overlap tables and announces page changes', async ({ page }) => {
    await page.goto('group/');
    const csv = generateCsv(1200);
    await page.setInputFiles('#group-multi-files', [
      csvPayload(csv, 'watchlist-a.csv'),
      csvPayload(csv, 'watchlist-b.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled({ timeout: 30_000 });
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(500);

    const pageStatus = page.locator('.ps-pagination__status');
    const prev = page.locator('#results-prev-page');
    const next = page.locator('#results-next-page');
    await expect(prev).toHaveAttribute('aria-disabled', 'true');
    await expect(pageStatus).toContainText('Page 1 of 3 · films 1–500 of 1200');
    const firstRow = await page.locator('tbody tr').first().textContent();

    await next.click();
    await expect(pageStatus).toContainText('Page 2 of 3 · films 501–1000 of 1200');
    await expect(page.locator('tbody tr')).toHaveCount(500);
    await expect(page.getByRole('status')).toContainText(
      'Showing films 501 to 1000 of 1200 (page 2 of 3).',
    );
    await expect(next).toBeFocused();
    expect(await page.locator('tbody tr').first().textContent()).not.toBe(firstRow);

    await next.click();
    await expect(pageStatus).toContainText('Page 3 of 3 · films 1001–1200 of 1200');
    await expect(page.locator('tbody tr')).toHaveCount(200);
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    await expect(prev).not.toHaveAttribute('aria-disabled', 'true');

    await expectAxeClean(page);
  });

  test('matches the landing header aria snapshot and passes an accessibility scan', async ({ page }) => {
    await page.goto('./');
    await expect(page.locator('.site-header')).toMatchAriaSnapshot(`
      - banner:
        - link "Project Shovel Unofficial":
          - /url: ./
    `);
    await expect(page.getByRole('navigation', { name: 'Tools' }).locator('a')).toHaveCount(2);
    await expectAxeClean(page);
  });
});
