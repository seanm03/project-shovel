import { expect, test } from '@playwright/test';
import { expectAxeClean, expectNoHorizontalOverflow } from '../helpers/a11y';
import { expectPosterTextInset } from '../helpers/poster';
import {
  cleanupLargeFixtures,
  fixturePath,
  largeFixturePath,
  watchlistPayload,
} from '../helpers/fixtures';

const base = process.env.VITE_BASE_PATH || '/';

test.afterEach(() => {
  cleanupLargeFixtures();
});

test.describe('Random picker', () => {
  test('picks a film and rolls again', async ({ page }) => {
    await page.goto('random/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Random Movie Picker');

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary').filter({ hasText: 'Found 5 film(s)' })).toBeVisible();
    await expect(page.locator('#pick-button')).toBeEnabled();

    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expect(page.getByText(/1 of 5 matching films/)).toBeVisible();
    await expect(page.getByRole('status')).toHaveText('Picked 1 film(s) from 5 matching film(s).');

    const firstTitle = await page.locator('#result-heading-0').textContent();
    await page.locator('#roll-again-button').click();
    await expect(page.getByRole('status')).toContainText('Rolled again');
    await expect(page.locator('#result-heading-0')).toBeVisible();
    expect(firstTitle).toBeTruthy();

    await expectAxeClean(page);
  });

  test('requires inline confirmation for renamed files', async ({ page }) => {
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', fixturePath('my-watchlist.csv'));
    await expect(page.locator('#random-watchlist-file-confirm')).toBeVisible();
    await expect(page.locator('#pick-button')).toBeDisabled();
    await page.locator('#random-watchlist-file-confirm').check();
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
  });

  test('shows error states without echoing file contents', async ({ page }) => {
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', fixturePath('watched.csv'));
    await expect(page.locator('#random-watchlist-file-error')).toContainText(
      'This file is watched.csv, not watchlist.csv.',
    );
    await expect(page.locator('#pick-button')).toHaveCount(0);
    await expect(page.getByRole('status')).toHaveText('');
  });

  test('moves focus to the upload input from the error summary', async ({ page }) => {
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a csv'),
    });
    const link = page.locator('.error-summary a').first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.locator('#random-watchlist-file')).toBeFocused();
  });

  test('supports a keyboard-only flow and reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await page.locator('#roll-again-button').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#roll-again-button')).toBeFocused();
  });

  test('matches the header aria snapshot', async ({ page }) => {
    await page.goto('random/');
    await expect(page.locator('.site-header')).toMatchAriaSnapshot(`
      - banner:
        - link "Project Shovel Unofficial":
          - /url: ${base}
        - navigation "Tools":
          - link "Random Movie Picker":
            - /url: ${base}random/
          - link "Group Watchlist Picker":
            - /url: ${base}group/
    `);
  });

  test('keeps the collapsed Filters bar compact and pairs range inputs in rows', async ({ page }) => {
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');

    const collapsed = await page.locator('#filters-section').boundingBox();
    expect(collapsed?.height ?? Infinity).toBeLessThanOrEqual(50);

    await page.locator('#filters-section summary').click();
    await expect(page.locator('#filters-section')).toHaveAttribute('open', '');
    const yearFrom = await page.locator('#year-from').boundingBox();
    const yearTo = await page.locator('#year-to').boundingBox();
    expect(yearFrom && yearTo).toBeTruthy();
    expect(Math.abs((yearFrom?.y ?? 0) - (yearTo?.y ?? 0))).toBeLessThanOrEqual(2);
    expect(yearFrom?.x ?? 0).toBeLessThan(yearTo?.x ?? 0);

    const reset = page.locator('#reset-filters-button');
    await expect(reset).toBeDisabled();
    await page.locator('#year-from').fill('2003');
    await page.locator('#year-to').fill('2004');
    await expect(reset).toBeEnabled();
    await reset.click();
    await expect(page.locator('#year-from')).toHaveValue('');
    await expect(page.locator('#year-to')).toHaveValue('');
    await expect(reset).toBeDisabled();
    await expect(page.getByRole('status')).toContainText('Filters cleared.');
    await expectNoHorizontalOverflow(page);
  });

  test('reflows picked results without horizontal overflow at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('unicode_titles.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 11 film(s)');
    await page.locator('#sample-count').fill('3');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(3);
    await expectNoHorizontalOverflow(page);
  });

  test('keeps poster text inset inside the inner frame for 1 and 5 picks', async ({ page }) => {
    for (const count of [1, 5]) {
      await page.goto('random/');
      await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
      await expect(page.locator('#pick-button')).toBeEnabled();
      await page.locator('#sample-count').fill(String(count));
      await page.locator('#sample-count').blur();
      await page.locator('#pick-button').click();
      await expect(page.locator('.result-card')).toHaveCount(count);
      await expectPosterTextInset(page.locator('.result-card .film-poster').first());
    }
  });

  test('handles a large ten-thousand-row watchlist', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', largeFixturePath(10_000));
    await expect(page.locator('.stats-summary').filter({ hasText: 'Found 10000 film(s)' })).toBeVisible({
      timeout: 60_000,
    });
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
  });
});

test.describe('Random watchlist browser cache', () => {
  test('restores the latest watchlist after reload, replaces it with a newer upload, and deletes it with Remove file', async ({
    page,
  }) => {
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expect(page.locator('#random-watchlist-cache-status')).toContainText('Saved in this browser');
    await page.reload();
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expect(page.locator('#random-watchlist-cache-status')).toContainText(
      'Loaded from saved watchlist (saved ',
    );
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('unicode_titles.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 11 film(s)');
    await expect(page.locator('#random-watchlist-cache-status')).toContainText('Saved in this browser');
    await page.reload();
    await expect(page.locator('.stats-summary')).toContainText('Found 11 film(s)');

    await page.locator('#remove-file-button').click();
    await expect(page.locator('.stats-summary')).toHaveCount(0);
    expect(
      await page.evaluate(() => localStorage.getItem('project-shovel.watchlist-cache.v1')),
    ).toBeNull();
    await page.reload();
    await expect(page.locator('.stats-summary')).toHaveCount(0);
    await expect(page.locator('#random-watchlist-cache-status')).toHaveCount(0);
    await expect(page.locator('#pick-button')).toHaveCount(0);
  });
});
