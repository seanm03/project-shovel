import { expect, test } from '@playwright/test';
import {
  expectCspMeta,
  expectFontsLoaded,
  expectNetworkClean,
  expectNoCspViolations,
  expectStylesheetsSelfHosted,
  installCspMonitor,
  monitorNetwork,
} from '../helpers/a11y';
import { watchlistPayload } from '../helpers/fixtures';

const basePath = process.env.VITE_BASE_PATH || '/';

test.describe('Assets, CSP, and self-hosted fonts', () => {
  test('serves same-origin hashed fonts without CSP violations and keeps results inline-style free', async ({
    page,
  }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    const origin = new URL(page.url()).origin;
    await expectCspMeta(page);
    await expectFontsLoaded(page);
    await expectStylesheetsSelfHosted(page);

    const fontResources = await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => name.endsWith('.woff2')),
    );
    expect(fontResources.length).toBeGreaterThan(0);
    for (const url of fontResources) {
      expect(new URL(url).origin).toBe(origin);
      expect(url).toContain(`${basePath}assets/`);
    }

    const headingFont = await page
      .getByRole('heading', { level: 1 })
      .evaluate((element) => getComputedStyle(element).fontFamily);
    expect(headingFont).toContain('Archivo Variable');

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('.results [style]')).toHaveCount(0);
    await expect(page.locator('.results img, .results svg')).toHaveCount(0);

    await page.goto('group/');
    await expectCspMeta(page);
    await expectFontsLoaded(page);
    await expectStylesheetsSelfHosted(page);
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expect(page.locator('table [style]')).toHaveCount(0);
    await expect(page.locator('table img, table svg')).toHaveCount(0);
    await expect(page.locator('table ul.ps-who[aria-label="Participants"]')).toHaveCount(3);
    const participantOrders = await page
      .locator('table ul.ps-who[aria-label="Participants"]')
      .evaluateAll((lists) =>
        lists.map((list) =>
          Array.from(list.querySelectorAll('li')).map((item) => item.textContent?.trim()),
        ),
      );
    expect(participantOrders).toEqual([
      ['watchlist-alice', 'watchlist-bob'],
      ['watchlist-alice', 'watchlist-bob'],
      ['watchlist-alice', 'watchlist-bob'],
    ]);

    const fontsTxt = await page.request.get(`${origin}${basePath}licenses/FONTS.txt`);
    expect(fontsTxt.status()).toBe(200);
    const fontsBody = await fontsTxt.text();
    expect(fontsBody).toContain('@fontsource-variable/archivo@5.3.1');
    expect(fontsBody).toContain('@fontsource-variable/dm-sans@5.3.1');
    expect(fontsBody).toContain('@fontsource-variable/jetbrains-mono@5.3.1');
    expect(fontsBody).toContain('OFL-1.1');
    const oflTxt = await page.request.get(`${origin}${basePath}licenses/OFL-1.1.txt`);
    expect(oflTxt.status()).toBe(200);
    expect(await oflTxt.text()).toContain('SIL OPEN FONT LICENSE Version 1.1');

    await expectNoCspViolations(page);
    expectNetworkClean(monitor, { origin, basePath });
  });

  test('landing is zero-JS, same-origin, base-path-correct, and CSP-clean', async ({ page }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('./');
    const origin = new URL(page.url()).origin;
    await expectCspMeta(page);
    await expectFontsLoaded(page);
    await expectStylesheetsSelfHosted(page);

    const scripts = await page.evaluate(() => document.querySelectorAll('script').length);
    expect(scripts).toBe(0);
    expect(monitor.requests.filter((url) => /\.js(\?|$)/.test(url))).toEqual([]);

    const headingFont = await page
      .getByRole('heading', { level: 1 })
      .evaluate((element) => getComputedStyle(element).fontFamily);
    expect(headingFont).toContain('Archivo Variable');

    const licensesHref = await page
      .locator('.site-footer a', { hasText: 'Licenses' })
      .getAttribute('href');
    expect(licensesHref).toBe(`${basePath}licenses/FONTS.txt`);
    const tmdbNotice =
      'This website uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.';
    await expect(page.locator('.ps-attribution')).toContainText(tmdbNotice);
    const tmdbTxt = await page.request.get(`${origin}${basePath}licenses/TMDB.txt`);
    expect(tmdbTxt.status()).toBe(200);
    const tmdbBody = await tmdbTxt.text();
    expect(tmdbBody).toContain(tmdbNotice);
    expect(tmdbBody).toContain('2026-12-25');
    const tmdbLogo = await page.request.get(`${origin}${basePath}assets/tmdb-logo.svg`);
    expect(tmdbLogo.status()).toBe(200);
    expect(await tmdbLogo.text()).toContain('<svg');
    await expect(page.locator('.site-header nav')).toHaveCount(0);
    await expect(page.locator('a[href="./random/"]')).toHaveCount(1);
    await expect(page.locator('a[href="./group/"]')).toHaveCount(1);
    await expect(page.locator('a[href="./random/"]').first()).toBeVisible();
    await expect(page.locator('a[href="./group/"]').first()).toBeVisible();

    await expectNoCspViolations(page);
    expectNetworkClean(monitor, { origin, basePath });
  });

  test('404 is zero-JS, CSP-clean, and base-path-correct', async ({ page }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('404.html');
    const origin = new URL(page.url()).origin;
    await expectCspMeta(page);
    await expectStylesheetsSelfHosted(page);

    const scripts = await page.evaluate(() => document.querySelectorAll('script').length);
    expect(scripts).toBe(0);
    expect(monitor.requests.filter((url) => /\.js(\?|$)/.test(url))).toEqual([]);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Page not found/);
    await expect(page.locator('#home-link')).toHaveAttribute('href', basePath);
    await expect(page.locator('a', { hasText: 'Random Movie Picker' }).first()).toHaveAttribute(
      'href',
      `${basePath}random/`,
    );
    await expect(page.locator('a', { hasText: 'Group Watchlist Picker' }).first()).toHaveAttribute(
      'href',
      `${basePath}group/`,
    );
    const licensesHref = await page
      .locator('.site-footer a', { hasText: 'Licenses' })
      .getAttribute('href');
    expect(licensesHref).toBe(`${basePath}licenses/FONTS.txt`);

    await expectNoCspViolations(page);
    expectNetworkClean(monitor, { origin, basePath });
  });
});
