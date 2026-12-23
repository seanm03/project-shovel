import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixturePath, largeFixturePath, watchlistPayload } from '../helpers/fixtures';

const base = process.env.VITE_BASE_PATH || '/';

test.describe('Random picker', () => {
  test('picks a film and rolls again', async ({ page }) => {
    await page.goto('random/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pick a film for me');

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary').filter({ hasText: 'Found 5 film(s)' })).toBeVisible();
    await expect(page.locator('#pick-button')).toBeEnabled();

    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expect(page.getByText(/1 of 5 matching film\(s\)/)).toBeVisible();

    const firstTitle = await page.locator('#result-heading-0').textContent();
    await page.locator('#roll-again-button').click();
    await expect(page.getByRole('status')).toContainText('Rolled again');
    await expect(page.locator('#result-heading-0')).toBeVisible();
    expect(firstTitle).toBeTruthy();

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(
      accessibilityScanResults.violations.filter(
        (violation) => violation.impact === 'critical' || violation.impact === 'serious',
      ),
    ).toEqual([]);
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
          - link "Pick for me":
            - /url: ${base}random/
          - link "Find common films":
            - /url: ${base}group/
    `);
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
