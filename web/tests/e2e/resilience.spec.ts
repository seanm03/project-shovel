import { expect, test } from '@playwright/test';
import { expectAxeClean, expectNoHorizontalOverflow, expectSingleStatusRegion } from '../helpers/a11y';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';
import { createTmdbMock, FAKE_TMDB_TOKEN } from '../helpers/tmdb-mock';

test.describe('Resilience: motion, Unicode, long titles, safe links, forced colors', () => {
  test('ships static hero art with the full-bleed dot layer on every page', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const path of ['./', 'random/', 'group/']) {
      await page.goto(path);
      const result = await page.evaluate(() => {
        const art = document.querySelector('.ps-hero__art');
        const svg = document.querySelector('.ps-hero-art__svg');
        const dots = document.querySelector('.ps-hero__dots');
        return {
          artAnimation: art ? getComputedStyle(art).animationName : null,
          svgAnimation: svg ? getComputedStyle(svg).animationName : null,
          dotsPointer: dots ? getComputedStyle(dots).pointerEvents : null,
          artHidden: art?.getAttribute('aria-hidden') ?? null,
        };
      });
      expect(result.artAnimation, path).toBe('none');
      expect(result.svgAnimation, path).toBe('none');
      expect(result.dotsPointer, path).toBe('none');
      expect(result.artHidden, path).toBe('true');
    }
  });

  test('defines real transitions in normal mode and disables them for reduced motion on both tools', async ({
    page,
  }) => {
    const readStyles = () =>
      page.evaluate(() => {
        const card = document.querySelector('.result-card');
        const poster = document.querySelector('.film-poster');
        const control = document.querySelector('#pick-button, #compare-button');
        const tableScroll = document.querySelector('.table-scroll');
        return {
          scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
          cardTransition: card ? parseFloat(getComputedStyle(card).transitionDuration) : null,
          cardAnimation: card ? getComputedStyle(card).animationName : null,
          controlTransition: control ? parseFloat(getComputedStyle(control).transitionDuration) : null,
          posterAnimation: poster ? getComputedStyle(poster).animationName : '',
          tableTransition: tableScroll
            ? parseFloat(getComputedStyle(tableScroll).transitionDuration)
            : null,
        };
      });

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    const normalRandom = await readStyles();
    expect(normalRandom.controlTransition).toBeGreaterThan(0);
    expect(normalRandom.cardTransition).toBeGreaterThan(0);
    expect(normalRandom.cardAnimation).toBe('result-reveal');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    const reducedRandom = await readStyles();
    expect(reducedRandom.scrollBehavior).toBe('auto');
    expect(reducedRandom.controlTransition).toBeLessThan(0.001);
    expect(reducedRandom.cardTransition).toBeLessThan(0.001);
    expect(reducedRandom.cardAnimation).toBe('none');
    expect(reducedRandom.posterAnimation).toBe('none');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    const normalGroup = await readStyles();
    expect(normalGroup.controlTransition).toBeGreaterThan(0);
    expect(normalGroup.tableTransition).toBeGreaterThan(0);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reducedGroup = await readStyles();
    expect(reducedGroup.controlTransition).toBeLessThan(0.001);
    expect(reducedGroup.tableTransition).toBeLessThan(0.001);
  });

  test('renders Unicode and very long titles literally without horizontal overflow', async ({
    page,
  }) => {
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('unicode_titles.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 11 film(s)');
    await page.locator('#sample-count').fill('10');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(10);
    const targets = ['Amélie', '千と千尋の神隠し', 'فيلم اصطناعي', 'סרט סינתטי', '🎬 Synthetic Emoji'];
    const resultsText = (await page.locator('.results').textContent()) ?? '';
    expect(targets.filter((title) => resultsText.includes(title)).length).toBeGreaterThanOrEqual(4);
    await expect(page.locator('.result-card h3 [dir="auto"]')).toHaveCount(10);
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

  for (const failure of ['quota', 'unavailable'] as const) {
    test(`Random keeps picking and shows graceful storage hints when localStorage.setItem fails (${failure})`, async ({
      page,
    }) => {
      await page.addInitScript((mode) => {
        Storage.prototype.setItem = function setItem() {
          if (mode === 'quota') {
            throw new DOMException('full', 'QuotaExceededError');
          }
          throw new DOMException('denied', 'SecurityError');
        };
      }, failure);
      await page.goto('random/');
      await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
      await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
      const cacheHint = page.locator('#random-watchlist-cache-status');
      await expect(cacheHint).toContainText(
        'This watchlist could not be saved in this browser (storage is full or unavailable).',
      );
      await expect(cacheHint).toContainText('It stays loaded for this visit.');
      await expect(page.locator('#pick-button')).toBeEnabled();
      expect(
        await page.evaluate(() => localStorage.getItem('project-shovel.watchlist-cache.v1')),
      ).toBeNull();

      await page.locator('#pick-button').click();
      await expect(page.locator('.result-card')).toHaveCount(1);
      await expect(page.locator('#result-heading-0')).toBeFocused();
      await expect(cacheHint).toContainText('could not be saved in this browser');
      await expectSingleStatusRegion(page);
      await expectAxeClean(page);

      if ((await page.locator('#tmdb-key-panel').count()) > 0) {
        const mock = await createTmdbMock(page);
        await page.locator('#tmdb-key-remember').check();
        await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
        await page.locator('#tmdb-key-submit').click();
        await expect(page.locator('#tmdb-key-status')).toContainText(
          'TMDB token is active for this page session.',
        );
        await expect(page.locator('#tmdb-key-remember-notice')).toContainText(
          'could not be saved in this browser (storage is full or unavailable)',
        );
        await expect(page.locator('[role="status"]')).toContainText(
          'TMDB token accepted, but it could not be saved in this browser',
        );
        await expect(page.locator('#tmdb-key-remember')).not.toBeChecked();
        expect(
          await page.evaluate(() => localStorage.getItem('project-shovel.tmdb-session.v1')),
        ).toBeNull();
        await page.locator('#roll-again-button').click();
        await expect(page.locator('.result-card')).toHaveCount(1);
        await expect(page.locator('.result-card .film-poster__image')).toHaveCount(1);
        await expectSingleStatusRegion(page);
        await expectAxeClean(page);
        mock.expectClean();
      }
    });
  }});
