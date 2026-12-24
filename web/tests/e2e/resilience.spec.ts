import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow } from '../helpers/a11y';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';

const unicodeCsv = [
  'Date,Name,Year,Letterboxd URI',
  '2024-01-01,Amélie,2001,https://boxd.it/u1',
  '2024-01-02,千と千尋の神隠し,2001,https://boxd.it/u2',
  '2024-01-03,فيلم اصطناعي,2010,https://boxd.it/u3',
  '2024-01-04,סרט סינתטי,2011,https://boxd.it/u4',
  '2024-01-05,🎬 Synthetic Emoji,2020,https://boxd.it/u5',
].join('\n');

test.describe('Resilience: motion, Unicode, long titles, safe links, forced colors', () => {
  test('honors reduced motion preferences', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);

    const styles = await page.evaluate(() => {
      const card = document.querySelector('.result-card');
      const poster = document.querySelector('.film-poster');
      return {
        scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
        cardTransition: card ? getComputedStyle(card).transitionDuration : '',
        posterAnimation: poster ? getComputedStyle(poster).animationName : '',
      };
    });
    expect(styles.scrollBehavior).toBe('auto');
    expect(parseFloat(styles.cardTransition)).toBeLessThan(0.001);
    expect(styles.posterAnimation).toBe('none');
  });

  test('renders Unicode and very long titles literally without horizontal overflow', async ({
    page,
  }) => {
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', csvPayload(unicodeCsv, 'watchlist.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#sample-count').fill('5');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(5);
    for (const title of ['Amélie', '千と千尋の神隠し', 'فيلم اصطناعي', 'סרט סינתטי', '🎬 Synthetic Emoji']) {
      await expect(page.locator('.results')).toContainText(title);
    }
    await expect(page.locator('.result-card h3 [dir="auto"]')).toHaveCount(5);
    await expectNoHorizontalOverflow(page);

    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('long_field.csv'));
    await expect(page.locator('.error-summary')).toBeVisible();
    await expect(page.locator('.result-card')).toHaveCount(0);

    const longTitle = 'L'.repeat(800);
    await page.goto('random/');
    await page.setInputFiles(
      '#random-watchlist-file',
      csvPayload(
        `Date,Name,Year,Letterboxd URI\n2024-01-01,${longTitle},2000,https://boxd.it/long\n`,
      ),
    );
    await expect(page.locator('.stats-summary')).toContainText('Found 1 film(s)');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    const headingText = await page.locator('#result-heading-0').textContent();
    expect((headingText ?? '').length).toBeGreaterThan(500);
    await expect(page.locator('#result-heading-0 [dir="auto"]')).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('renders safe Letterboxd links only in the group table', async ({ page }) => {
    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('bad_uri_scheme.csv'),
      watchlistPayload('bad_uri_scheme.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(4);
    await expect(page.locator('tbody a')).toHaveCount(0);
    await expect(page.locator('tbody')).toContainText('Javascript Uri');
    await expect(page.locator('tbody')).toContainText('Http Example');

    await page.locator('#start-over-button').click();
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv'),
      watchlistPayload('group_alice.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(4);
    const links = page.locator('tbody a');
    await expect(links).toHaveCount(4);
    await expect(links.first()).toHaveAttribute('target', '_blank');
    await expect(links.first()).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(links.first()).toContainText('(opens in a new tab)');
  });

  test('keeps focus visible under forced-colors mode', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(page.locator('#pick-button')).toBeFocused();
    const focus = await page.locator('#pick-button').evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        visible: element.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
      };
    });
    expect(focus.visible).toBe(true);
    expect(focus.outlineStyle).not.toBe('none');
    expect(focus.outlineWidth).toBeGreaterThan(0);
  });
});
