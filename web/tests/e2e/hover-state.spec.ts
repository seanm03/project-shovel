import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow } from '../helpers/a11y';
import { generateCsv } from '../helpers/csv';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';

async function computedColors(locator: import('@playwright/test').Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
    };
  });
}

test.describe('Visual interaction states', () => {
  test('uses variant-appropriate hover colors and control boundaries', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Hover states require a desktop pointer.');
    await page.emulateMedia({ reducedMotion: 'reduce' });

    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();

    const pick = page.locator('#pick-button');
    await expect.poll(async () => (await computedColors(pick)).backgroundColor).toBe(
      'rgb(0, 224, 84)',
    );
    await pick.hover();
    await expect.poll(async () => (await computedColors(pick)).backgroundColor).toBe(
      'rgb(49, 237, 117)',
    );

    const remove = page.locator('#remove-file-button');
    expect((await computedColors(remove)).color).toBe('rgb(255, 123, 134)');
    await remove.hover();
    await expect.poll(async () => (await computedColors(remove)).backgroundColor).toBe(
      'rgb(53, 26, 29)',
    );
    expect((await computedColors(remove)).color).toBe('rgb(255, 160, 168)');

    const focusRing = async (locator: import('@playwright/test').Locator) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          outlineColor: style.outlineColor,
          outlineWidth: style.outlineWidth,
          boxShadow: style.boxShadow,
        };
      });
    await page.keyboard.press('Tab');
    await pick.focus();
    await expect.poll(async () => pick.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    expect(await focusRing(pick)).toEqual({
      outlineColor: 'rgb(6, 21, 10)',
      outlineWidth: '3px',
      boxShadow: 'rgb(15, 20, 25) 0px 0px 0px 2px, rgb(255, 255, 255) 0px 0px 0px 5px',
    });
    await remove.focus();
    await expect.poll(async () => remove.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    const removeFocus = await focusRing(remove);
    expect(removeFocus.outlineColor).toBe('rgb(6, 21, 10)');
    expect(removeFocus.boxShadow).toContain('rgb(255, 255, 255)');

    const disabledStepper = page.locator('.ps-stepper__btn[aria-disabled="true"]');
    await disabledStepper.hover();
    expect((await computedColors(disabledStepper)).backgroundColor).toBe('rgb(26, 34, 42)');
    expect((await computedColors(disabledStepper)).color).toBe('rgb(140, 155, 168)');

    const enabledStepper = page.locator('.ps-stepper__btn:not([aria-disabled="true"])');
    await enabledStepper.hover();
    await expect.poll(async () => (await computedColors(enabledStepper)).backgroundColor).toBe(
      'rgb(41, 54, 66)',
    );

    const expectedFocusRing = {
      outlineColor: 'rgb(6, 21, 10)',
      outlineWidth: '3px',
      boxShadow: 'rgb(15, 20, 25) 0px 0px 0px 2px, rgb(255, 255, 255) 0px 0px 0px 5px',
    };
    await page.keyboard.press('Tab');
    await disabledStepper.focus();
    await expect.poll(async () => disabledStepper.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    expect(await focusRing(disabledStepper)).toEqual(expectedFocusRing);
    await enabledStepper.focus();
    await expect.poll(async () => enabledStepper.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    expect(await focusRing(enabledStepper)).toEqual(expectedFocusRing);

    await page.mouse.move(0, 0);
    const detailsBorder = await page
      .locator('details')
      .evaluate((element) => getComputedStyle(element).borderTopColor);
    expect(detailsBorder).toBe('rgb(107, 128, 145)');

    await page.setInputFiles('#random-watchlist-file', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a csv'),
    });
    await expect(page.locator('.error-summary a')).toBeVisible();
    const errorLinkBox = await page.locator('.error-summary a').first().boundingBox();
    expect(errorLinkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await page.locator('#pick-button').click();
    const resultLinkBox = await page.locator('.result-card__link').first().boundingBox();
    expect(resultLinkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await page.goto('group/');
    const startOver = page.locator('#start-over-button');
    expect((await computedColors(startOver)).backgroundColor).toBe('rgb(34, 45, 54)');
    await startOver.hover();
    await expect.poll(async () => (await computedColors(startOver)).backgroundColor).toBe(
      'rgb(41, 54, 66)',
    );
    expect((await computedColors(startOver)).backgroundColor).not.toBe('rgb(49, 237, 117)');
    await page.keyboard.press('Tab');
    await startOver.focus();
    await expect.poll(async () => startOver.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    const startOverFocus = await focusRing(startOver);
    expect(startOverFocus.outlineColor).toBe('rgb(6, 21, 10)');
    expect(startOverFocus.boxShadow).toBe(
      'rgb(15, 20, 25) 0px 0px 0px 2px, rgb(255, 255, 255) 0px 0px 0px 5px',
    );

    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();

    const tableBorder = await page
      .locator('.table-scroll')
      .evaluate((element) => getComputedStyle(element).borderTopColor);
    expect(tableBorder).toBe('rgb(107, 128, 145)');

    const sortButton = page.locator('thead th button').first();
    await sortButton.hover();
    await expect.poll(async () => (await computedColors(sortButton)).backgroundColor).toBe(
      'rgb(41, 54, 66)',
    );
    expect((await computedColors(sortButton)).borderColor).toBe('rgb(138, 159, 176)');
    await page.keyboard.press('Tab');
    await sortButton.focus();
    await expect.poll(async () => sortButton.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    expect(await focusRing(sortButton)).toEqual(expectedFocusRing);

    const filmLinkBox = await page.locator('tbody .ps-film-cell a').first().boundingBox();
    expect(filmLinkBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    await page.goto('group/');
    const largeCsv = generateCsv(1200);
    await page.setInputFiles('#group-multi-files', [
      csvPayload(largeCsv, 'watchlist-a.csv'),
      csvPayload(largeCsv, 'watchlist-b.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled({ timeout: 30_000 });
    await page.locator('#compare-button').click();
    await expect(page.locator('.ps-pagination')).toBeVisible();
    const prevPage = page.locator('#results-prev-page');
    const nextPage = page.locator('#results-next-page');
    await page.keyboard.press('Tab');
    await prevPage.focus();
    await expect.poll(async () => prevPage.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    expect(await prevPage.getAttribute('aria-disabled')).toBe('true');
    expect(await focusRing(prevPage)).toEqual(expectedFocusRing);
    await nextPage.focus();
    await expect.poll(async () => nextPage.evaluate((element) => element.matches(':focus-visible'))).toBe(
      true,
    );
    expect(await nextPage.getAttribute('aria-disabled')).toBeNull();
    expect(await focusRing(nextPage)).toEqual(expectedFocusRing);
  });

  test('wraps a 100-character unbroken filename at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('random/');
    const longName = `${'a'.repeat(100)}.csv`;
    const csv = 'Date,Name,Year,Letterboxd URI\n2024-01-01,Long Name Film,2001,https://boxd.it/ln01\n';
    await page.setInputFiles('#random-watchlist-file', csvPayload(csv, longName));
    await expect(page.locator('.confirm')).toBeVisible();
    const legend = await page.locator('.confirm legend').boundingBox();
    const viewport = page.viewportSize();
    expect(legend?.width ?? Infinity).toBeLessThanOrEqual(viewport?.width ?? 0);
    await expect(page.locator('.confirm__legend-name')).toHaveAttribute('dir', 'auto');
    await expectNoHorizontalOverflow(page);
  });

  test('paints 404 content above the decorative art', async ({ page }) => {
    await page.goto('404.html');
    await expect(page.locator('#home-link')).toBeVisible();
    const linkBox = await page.locator('#home-link').boundingBox();
    expect(linkBox).not.toBeNull();
    const hitTag = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return element?.closest('#home-link') ? 'link' : (element?.tagName ?? '');
    }, { x: (linkBox?.x ?? 0) + (linkBox?.width ?? 0) / 2, y: (linkBox?.y ?? 0) + (linkBox?.height ?? 0) / 2 });
    expect(hitTag).toBe('link');
    const stacking = await page.evaluate(() => {
      const content = document.querySelector('.ps-not-found__content');
      const art = document.querySelector('.ps-not-found__art');
      return {
        contentPosition: content ? getComputedStyle(content).position : '',
        contentZ: content ? getComputedStyle(content).zIndex : '',
        artPosition: art ? getComputedStyle(art).position : '',
        artZ: art ? getComputedStyle(art).zIndex : '',
      };
    });
    expect(stacking.contentPosition).toBe('relative');
    expect(Number(stacking.contentZ)).toBeGreaterThan(Number(stacking.artZ));
  });
});
