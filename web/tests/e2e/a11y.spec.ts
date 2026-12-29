import { expect, test } from '@playwright/test';
import {
  expectAxeClean,
  expectCspMeta,
  expectLandmarks,
  expectNoCspViolations,
  expectNoErrorEcho,
  expectNoHorizontalOverflow,
  expectSingleMainHeading,
  expectSingleStatusRegion,
  installCspMonitor,
} from '../helpers/a11y';
import { csvPayload, fixturePath, watchlistPayload } from '../helpers/fixtures';
import { createTmdbMock, FAKE_TMDB_TOKEN } from '../helpers/tmdb-mock';

const fakeCoreMode = (process.env.VITE_CORE_MODE ?? 'wasm').toLowerCase() === 'fake';

test.describe('Accessibility across pages and states', () => {
  test('landing and 404 pass axe, landmarks, skip link, and reflow', async ({ page }) => {
    await installCspMonitor(page);
    const projectViewport = page.viewportSize();
    await page.goto('./');
    await expectCspMeta(page);
    await expectSingleMainHeading(page);
    await expectLandmarks(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Project Shovel');
    await expect(page.locator('.site-header')).toHaveCount(1);
    await expect(page.locator('.site-footer')).toHaveCount(1);
    await expect(page.locator('.site-header nav')).toHaveCount(0);
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'Project Shovel Unofficial' }),
    ).toBeVisible();
    const toolsNav = page.getByRole('navigation', { name: 'Tools' });
    await expect(toolsNav.locator('a[href="./random/"]')).toHaveCount(1);
    await expect(toolsNav.locator('a[href="./group/"]')).toHaveCount(1);
    await expectAxeClean(page);
    await expectNoHorizontalOverflow(page);

    const readDotsCoverage = () =>
      page.evaluate(() => {
        const heroEl = document.querySelector('.ps-hero--landing');
        const hero = heroEl?.getBoundingClientRect();
        const dotsEl = document.querySelector('.ps-hero__dots');
        const dots = dotsEl?.getBoundingClientRect();
        if (!hero || !dots || !dotsEl || !heroEl) {
          return null;
        }
        const style = getComputedStyle(heroEl);
        const borderLeft = parseFloat(style.borderLeftWidth) || 0;
        const borderRight = parseFloat(style.borderRightWidth) || 0;
        const borderTop = parseFloat(style.borderTopWidth) || 0;
        const borderBottom = parseFloat(style.borderBottomWidth) || 0;
        return {
          left: Math.abs(dots.left - (hero.left + borderLeft)),
          right: Math.abs(hero.right - borderRight - dots.right),
          top: Math.abs(dots.top - (hero.top + borderTop)),
          bottom: Math.abs(hero.bottom - borderBottom - dots.bottom),
          pointerEvents: getComputedStyle(dotsEl).pointerEvents,
        };
      });

    const desktopDots = await readDotsCoverage();
    expect(desktopDots).not.toBeNull();
    expect(desktopDots!.left).toBeLessThanOrEqual(2);
    expect(desktopDots!.right).toBeLessThanOrEqual(2);
    expect(desktopDots!.top).toBeLessThanOrEqual(2);
    expect(desktopDots!.bottom).toBeLessThanOrEqual(2);
    expect(desktopDots!.pointerEvents).toBe('none');

    await page.setViewportSize({ width: 320, height: 640 });
    await expectNoHorizontalOverflow(page);
    await expectAxeClean(page);
    const mobileDots = await readDotsCoverage();
    expect(mobileDots).not.toBeNull();
    expect(mobileDots!.left).toBeLessThanOrEqual(2);
    expect(mobileDots!.right).toBeLessThanOrEqual(2);
    expect(mobileDots!.top).toBeLessThanOrEqual(2);
    expect(mobileDots!.bottom).toBeLessThanOrEqual(2);
    expect(mobileDots!.pointerEvents).toBe('none');

    if (projectViewport) {
      await page.setViewportSize(projectViewport);
    }
    await page.goto('404.html');
    await expectCspMeta(page);
    await expectSingleMainHeading(page);
    await expectLandmarks(page, 'Recovery');
    await expect(page.locator('.site-header nav.site-nav')).toHaveCount(0);
    const recoveryNav = page.getByRole('navigation', { name: 'Recovery' });
    await expect(recoveryNav.locator('#home-link')).toBeVisible();
    await expect(recoveryNav.getByRole('link', { name: 'Random Movie Picker' })).toHaveCount(1);
    await expect(recoveryNav.getByRole('link', { name: 'Group Watchlist Picker' })).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
    await expect(page.locator('script')).toHaveCount(0);
    await expect(page.locator('#home-link')).toBeVisible();
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /Page not found/);
    await expectAxeClean(page);
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 320, height: 640 });
    await expectNoHorizontalOverflow(page);
    await expectAxeClean(page);
    await expectNoCspViolations(page);
  });

  test('tool pages keep the header Tools nav with aria-current on the active tool', async ({ page }) => {
    await page.goto('random/');
    const toolsNav = page.locator('.site-header nav.site-nav');
    await expect(toolsNav).toHaveAttribute('aria-label', 'Tools');
    await expect(toolsNav.getByRole('link', { name: 'Random Movie Picker' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(toolsNav.getByRole('link', { name: 'Group Watchlist Picker' })).not.toHaveAttribute(
      'aria-current',
      'page',
    );

    await page.goto('group/');
    await expect(toolsNav.getByRole('link', { name: 'Random Movie Picker' })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(toolsNav.getByRole('link', { name: 'Group Watchlist Picker' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('Random idle, ready, renamed, error, no-films, zero-filter, single, multi, and reroll states', async ({
    page,
  }) => {
    await installCspMonitor(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await expectSingleMainHeading(page);
    await expectLandmarks(page);
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);
    await expectNoHorizontalOverflow(page);

    await page.locator('.skip-link').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expectAxeClean(page);

    await page.setInputFiles('#random-watchlist-file', fixturePath('my-watchlist.csv'));
    await expect(page.locator('#random-watchlist-file-confirm')).toBeVisible();
    await expectAxeClean(page);

    await page.setInputFiles('#random-watchlist-file', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a csv'),
    });
    await expect(page.locator('.error-summary')).toBeVisible();
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await expectAxeClean(page);

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('group_one_empty.csv'));
    await expect(page.locator('.empty-state')).toContainText('no films to pick from');
    await expectAxeClean(page);

    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#filters-section summary').click();
    await page.locator('#year-from').fill('3000');
    await page.locator('#year-to').fill('3000');
    await expect(page.locator('#zero-filter-state')).toBeVisible();
    await expectAxeClean(page);
    await page.locator('#clear-filters-button').click();
    await expect(page.locator('#zero-filter-state')).toHaveCount(0);

    await page.locator('#sample-count').fill('1');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expectAxeClean(page);

    await page.locator('#sample-count').fill('3');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(3);
    await expectAxeClean(page);
    await page.locator('#roll-again-button').click();
    await expect(page.locator('#roll-again-button')).toBeFocused();
    await expectAxeClean(page);
    await expectNoCspViolations(page);
  });

  test('Group initial, per-row error, renamed, duplicate label, results, sorted, threshold, and start-over states', async ({
    page,
  }) => {
    await installCspMonitor(page);
    await page.goto('group/');
    await expectCspMeta(page);
    await expectSingleMainHeading(page);
    await expectLandmarks(page);
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);
    await expectNoHorizontalOverflow(page);

    await page.setInputFiles('#participant-file-1', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a csv'),
    });
    await expect(page.locator('.error-summary')).toBeVisible();
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await expectAxeClean(page);

    await page.setInputFiles('#participant-file-1', watchlistPayload('group_alice.csv', 'watchlist-alice.csv'));
    await page.setInputFiles('#participant-file-2', fixturePath('my-watchlist.csv'));
    await expect(page.locator('#participant-file-2-confirm')).toBeVisible();
    await expectAxeClean(page);

    await page.locator('#participant-file-2-confirm').check();
    await page.locator('#participant-label-2').fill('watchlist-alice');
    await page.locator('#compare-button').click();
    await expect(page.locator('.error-summary')).toContainText('Labels must be unique');
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await expectAxeClean(page);

    await page.locator('#start-over-button').click();
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
      watchlistPayload('group_carol.csv', 'watchlist-carol.csv'),
    ]);
    await expect(page.locator('.stats-summary').filter({ hasText: 'Found 3 film(s)' })).toBeVisible();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expectAxeClean(page);

    await page.getByRole('button', { name: /^Film/ }).click();
    await expectAxeClean(page);

    await page.locator('#filters-section summary').click();
    await expect(page.locator('#year-from')).toBeVisible();
    await expectAxeClean(page);
    await page.locator('#year-from').fill('2010');
    await expect(page.locator('#group-zero-filter-state')).toBeVisible();
    await expect(page.locator('#export-group-csv')).toHaveCount(0);
    await expectAxeClean(page);
    await page.locator('#group-clear-filters-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await expect(page.locator('#year-from')).toHaveValue('');
    await expectAxeClean(page);

    await page.locator('#overlap-threshold').fill('3');
    await page.locator('#overlap-threshold').blur();
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await expectAxeClean(page);

    await page.locator('#start-over-button').click();
    await expect(page.locator('.participant-row')).toHaveCount(2);
    await expect(page.locator('#group-heading')).toBeFocused();
    await expectAxeClean(page);
    await expectNoCspViolations(page);
  });

  test('Group zero-overlap and maximum-participant states', async ({ page }) => {
    await installCspMonitor(page);
    await page.goto('group/');
    await expectCspMeta(page);
    await expectLandmarks(page);
    await page.setInputFiles('#group-multi-files', [
      csvPayload('Date,Name,Year,Letterboxd URI\n2024-01-01,Only A,2000,https://boxd.it/oa01\n'),
      csvPayload('Date,Name,Year,Letterboxd URI\n2024-01-01,Only B,2001,https://boxd.it/ob02\n'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('.empty-state')).toContainText('No film appears in at least 2');
    await expectAxeClean(page);

    await page.locator('#start-over-button').click();
    for (let i = 0; i < 8; i += 1) {
      await page.locator('#add-participant-button').click();
    }
    await expect(page.locator('.participant-row')).toHaveCount(10);
    await expect(page.locator('#add-participant-button')).toBeDisabled();
    await expectAxeClean(page);
    await expectNoCspViolations(page);
  });

  test('reflow at 320px and text-spacing overrides do not overflow', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('random/');
    await expectCspMeta(page);
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expectNoHorizontalOverflow(page);

    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.locator('#filters-section summary').click();
    await page.locator('#year-from').fill('2003');
    await page.locator('#year-to').fill('2003');
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expectNoHorizontalOverflow(page);

    const applyTextSpacing = async () => {
      await page.evaluate(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(
          '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }',
        );
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      });
    };

    await applyTextSpacing();
    await expectNoHorizontalOverflow(page);

    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await applyTextSpacing();
    await expectNoHorizontalOverflow(page);
  });

  test('Random saved-watchlist cache hint states pass axe and keep one status region', async ({
    page,
  }) => {
    await installCspMonitor(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    const hint = page.locator('#random-watchlist-cache-status');
    await expect(hint).toContainText('Saved in this browser (saved ');
    await expect(hint).toContainText('Remove file to delete the saved watchlist copy.');
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);

    await page.reload();
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expect(hint).toContainText('Loaded from saved watchlist (saved ');
    await expect(page.locator('[role="status"]')).toContainText('Loaded saved watchlist from this device');
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);
    await expectNoCspViolations(page);
  });

  test('BYOK remember checkbox, request warning banner, and remembered states pass axe and status checks (real-WASM only)', async ({
    page,
  }) => {
    test.skip(fakeCoreMode, 'BYOK states require the real-WASM build.');
    const mock = await createTmdbMock(page);
    mock.options.configurationStatus = 429;
    mock.options.configurationHeaders = {
      'retry-after': '7',
      'x-ratelimit-limit': '40',
      'x-ratelimit-remaining': '0',
    };
    await installCspMonitor(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await expectSingleMainHeading(page);
    await expectLandmarks(page);

    const remember = page.locator('#tmdb-key-remember');
    await expect(remember).toBeVisible();
    await expect(remember).not.toBeChecked();
    await expect(remember).toHaveAccessibleName('Remember this token on this device');
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);

    await remember.check();
    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-notice')).toContainText('Try again in 7 second(s).');
    const warning = page.locator('#tmdb-key-request-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('HTTP 429');
    await expect(warning).toContainText('0 of 40 requests remaining');
    await expect(page.locator('#tmdb-key-remember')).toBeEnabled();
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 390, height: 844 });
    await expectAxeClean(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    mock.options.configurationStatus = 200;
    mock.options.configurationHeaders = {};
    await page.locator('#tmdb-key-retry').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#tmdb-key-request-warning')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-remember')).toBeChecked();
    await expect(page.locator('#tmdb-key-remember-hint')).toContainText('Saved in this browser until');
    await expect(page.locator('#tmdb-key-request-count')).toContainText(
      'TMDB requests made with this token: 2.',
    );
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);

    await page.locator('#tmdb-key-remember').uncheck();
    await expect(page.locator('[role="status"]')).toContainText(
      'Saved TMDB token removed from this device.',
    );
    await expect(page.locator('#tmdb-key-remember')).toBeDisabled();
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);
    await expectNoCspViolations(page);
    mock.expectClean();
  });});
