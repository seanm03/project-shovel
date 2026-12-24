import { expect, test } from '@playwright/test';
import {
  expectNetworkClean,
  expectNoCspViolations,
  installCspMonitor,
  monitorNetwork,
} from '../helpers/a11y';
import { watchlistPayload } from '../helpers/fixtures';

const origin = 'http://127.0.0.1:4173';
const base = process.env.VITE_BASE_PATH || '/';

test.describe('Assets, CSP, and self-hosted fonts', () => {
  test('serves same-origin hashed fonts without CSP violations and keeps results inline-style free', async ({
    page,
  }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page, origin);
    await page.goto('random/');
    await page.evaluate(() => document.fonts.ready);

    const fontResources = await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => name.endsWith('.woff2')),
    );
    expect(fontResources.length).toBeGreaterThan(0);
    for (const url of fontResources) {
      expect(new URL(url).origin).toBe(origin);
      expect(url).toContain(`${base}assets/`);
    }

    const headingFont = await page
      .getByRole('heading', { level: 1 })
      .evaluate((element) => getComputedStyle(element).fontFamily);
    expect(headingFont).toContain('Archivo Variable');

    const cssText = await page.evaluate(async () => {
      const hrefs = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
        .map((link) => link.getAttribute('href'))
        .filter((href): href is string => Boolean(href));
      return (
        await Promise.all(hrefs.map(async (href) => (await fetch(href)).text()))
      ).join('\n');
    });
    expect(cssText).not.toContain('data:font/');
    expect(cssText).not.toContain('fonts.googleapis');
    expect(cssText).not.toContain('fonts.gstatic');

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('.results [style]')).toHaveCount(0);
    await expect(page.locator('.results img, .results svg')).toHaveCount(0);

    const fontsTxt = await page.request.get(`${origin}${base}licenses/FONTS.txt`);
    expect(fontsTxt.status()).toBe(200);
    const fontsBody = await fontsTxt.text();
    expect(fontsBody).toContain('@fontsource-variable/archivo@5.3.1');
    expect(fontsBody).toContain('@fontsource-variable/dm-sans@5.3.1');
    expect(fontsBody).toContain('@fontsource-variable/jetbrains-mono@5.3.1');
    expect(fontsBody).toContain('OFL-1.1');
    const oflTxt = await page.request.get(`${origin}${base}licenses/OFL-1.1.txt`);
    expect(oflTxt.status()).toBe(200);
    expect(await oflTxt.text()).toContain('SIL OPEN FONT LICENSE Version 1.1');

    await expectNoCspViolations(page);
    expectNetworkClean(monitor);
  });

  test('landing is zero-JS, same-origin, base-path-correct, and CSP-clean', async ({ page }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page, origin);
    await page.goto('./');
    await page.evaluate(() => document.fonts.ready);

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
    expect(licensesHref).toBe(`${base}licenses/FONTS.txt`);
    await expect(page.locator('a[href="./random/"]').first()).toBeVisible();
    await expect(page.locator('a[href="./group/"]').first()).toBeVisible();

    await expectNoCspViolations(page);
    expectNetworkClean(monitor);
  });

  test('404 is zero-JS, CSP-clean, and base-path-correct', async ({ page }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page, origin);
    await page.goto('404.html');

    const scripts = await page.evaluate(() => document.querySelectorAll('script').length);
    expect(scripts).toBe(0);
    expect(monitor.requests.filter((url) => /\.js(\?|$)/.test(url))).toEqual([]);
    await expect(page.locator('#home-link')).toHaveAttribute('href', base);
    await expect(page.locator('a', { hasText: 'Random Movie Picker' }).first()).toHaveAttribute(
      'href',
      `${base}random/`,
    );
    await expect(page.locator('a', { hasText: 'Group Watchlist Picker' }).first()).toHaveAttribute(
      'href',
      `${base}group/`,
    );
    const licensesHref = await page
      .locator('.site-footer a', { hasText: 'Licenses' })
      .getAttribute('href');
    expect(licensesHref).toBe(`${base}licenses/FONTS.txt`);

    await expectNoCspViolations(page);
    expectNetworkClean(monitor);
  });
});
