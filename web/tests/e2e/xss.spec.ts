import { expect, test } from '@playwright/test';
import { watchlistPayload } from '../helpers/fixtures';

test.describe('Untrusted CSV content', () => {
  test('renders XSS titles as literal text without executing scripts', async ({ page }) => {
    let dialogOpened = false;
    page.on('dialog', async (dialog) => {
      dialogOpened = true;
      await dialog.dismiss();
    });
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => consoleErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });

    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('xss_titles.csv'));
    await page.locator('#sample-count').fill('4');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(4);
    await expect(page.locator('.results').getByText('<script>window.__xss=1</script>').first()).toBeVisible();
    await expect(page.locator('.results').getByText('<img src=x onerror=alert(1)>').first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined();
    expect(dialogOpened).toBe(false);
    expect(consoleErrors).toEqual([]);
    await expect(page.locator('.results script')).toHaveCount(0);
    await expect(page.locator('.results img')).toHaveCount(0);
  });

  test('never renders javascript URIs as links', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => consoleErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('bad_uri_scheme.csv'));
    await page.locator('#sample-count').fill('4');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(4);
    await expect(page.locator('.result-card a')).toHaveCount(0);
    await expect(page.locator('a[href^="javascript"]')).toHaveCount(0);
    expect(consoleErrors).toEqual([]);
  });
});
