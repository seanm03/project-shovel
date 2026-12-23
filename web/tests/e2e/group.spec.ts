import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixturePath, watchlistPayload } from '../helpers/fixtures';


test.describe('Group picker', () => {
  test('compares three watchlists, sorts the table, and reruns on threshold change', async ({ page }) => {
    await page.goto('group/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Find common films');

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

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(
      accessibilityScanResults.violations.filter(
        (violation) => violation.impact === 'critical' || violation.impact === 'serious',
      ),
    ).toEqual([]);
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
    await page.setInputFiles('#participant-file-1', fixturePath('watched.csv'));
    // watched.csv is rejected; use valid disjoint files instead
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

  test('matches the landing header aria snapshot and passes an accessibility scan', async ({ page }) => {
    await page.goto('./');
    await expect(page.locator('.site-header')).toMatchAriaSnapshot(`
      - banner:
        - link "Project Shovel Unofficial":
          - /url: ./
        - navigation "Tools":
          - link "Pick for me":
            - /url: ./random/
          - link "Find common films":
            - /url: ./group/
    `);
    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(
      accessibilityScanResults.violations.filter(
        (violation) => violation.impact === 'critical' || violation.impact === 'serious',
      ),
    ).toEqual([]);
  });
});
