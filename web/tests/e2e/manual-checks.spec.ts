import { expect, test } from '@playwright/test';
import {
  captureScreenshot,
  MANUAL_CHECK_VIEWPORTS,
  recordAxe,
  writeAxeIncompleteReport,
  type ManualCheckViewport,
} from '../helpers/manual-checks';
import { expectNoErrorEcho, expectNoHorizontalOverflow } from '../helpers/a11y';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';
import { generateCsv } from '../helpers/csv';
import { createTmdbMock, FAKE_TMDB_TOKEN, type MockTmdbFilm } from '../helpers/tmdb-mock';

const fakeCoreMode = (process.env.VITE_CORE_MODE ?? 'wasm').toLowerCase() === 'fake';

const VIEWPORTS: ManualCheckViewport[] = ['desktop-1280x800', 'mobile-390x844'];

const GROUP_BYOK_FILMS: MockTmdbFilm[] = [
  {
    key: 'boxd:ccCC',
    title: 'Charlie Meridian',
    year: 2003,
    tmdbId: 301,
    status: 'matched',
    metadata: {
      runtime_minutes: 105,
      genres: [{ id: 18, name: 'Drama' }],
      director: 'Charlie Director',
      tagline: 'Charlie tagline.',
      overview: 'Charlie synopsis.',
      poster_path: '/charlie.jpg',
    },
  },
  {
    key: 'boxd:ddDD',
    title: 'Delta Orchard',
    year: 2004,
    tmdbId: 302,
    status: 'matched',
    metadata: {
      runtime_minutes: 110,
      genres: [{ id: 18, name: 'Drama' }],
      director: 'Delta Director',
      tagline: 'Delta tagline.',
      overview: 'Delta synopsis.',
      poster_path: '/delta.jpg',
    },
  },
  {
    key: 'boxd:bbBB',
    title: 'Bravo Junction',
    year: 2002,
    tmdbId: 303,
    status: 'matched',
    metadata: {
      runtime_minutes: 98,
      genres: [{ id: 35, name: 'Comedy' }],
      director: 'Bravo Director',
      tagline: 'Bravo tagline.',
      overview: 'Bravo synopsis.',
      poster_path: '/bravo.jpg',
    },
  },
];

test.describe('Owner manual-check automation', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium',
      'Captures both desktop and mobile viewports explicitly in a single project.',
    );
    await page.setViewportSize(MANUAL_CHECK_VIEWPORTS['desktop-1280x800']);
  });

  test.afterAll(({}, testInfo) => {
    if (testInfo.project.name !== 'chromium') {
      return;
    }
    writeAxeIncompleteReport();
  });

  test('captures landing, 404, and Random states with axe incomplete triage', async ({ page }) => {
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(MANUAL_CHECK_VIEWPORTS[viewport]);

      await page.goto('./');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Project Shovel');
      await expectNoHorizontalOverflow(page);
      await captureScreenshot(page, viewport, 'landing');
      await recordAxe(page, `landing ${viewport}`);

      await page.goto('404.html');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
      await expectNoHorizontalOverflow(page);
      await captureScreenshot(page, viewport, '404');
      await recordAxe(page, `404 ${viewport}`);

      await page.goto('random/');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Random Movie Picker');
      await captureScreenshot(page, viewport, 'random-idle');

      await page.locator('#random-watchlist-file').setInputFiles(watchlistPayload('valid_small.csv'));
      await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
      await captureScreenshot(page, viewport, 'random-loaded');

      await page.locator('#sample-count').fill('3');
      await page.locator('#pick-button').click();
      await expect(page.locator('.result-card')).toHaveCount(3);
      await expect(page.locator('#result-heading-0')).toBeFocused();
      await expectNoHorizontalOverflow(page);
      await captureScreenshot(page, viewport, 'random-picked');
      await recordAxe(page, `random picked ${viewport}`);

      await page.locator('#random-watchlist-file').setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('not a csv'),
      });
      await expect(page.locator('.error-summary')).toBeVisible();
      await expectNoErrorEcho(page);
      await captureScreenshot(page, viewport, 'random-error');
      await recordAxe(page, `random error ${viewport}`);
    }
  });

  test('captures Group empty, results, sorted, and threshold states with axe incomplete triage', async ({
    page,
  }) => {
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(MANUAL_CHECK_VIEWPORTS[viewport]);

      await page.goto('group/');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Group Watchlist Picker');
      await captureScreenshot(page, viewport, 'group-empty');
      await recordAxe(page, `group empty ${viewport}`);

      await page.setInputFiles('#group-multi-files', [
        watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
        watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
        watchlistPayload('group_carol.csv', 'watchlist-carol.csv'),
      ]);
      await expect(page.locator('#compare-button')).toBeEnabled();
      await page.locator('#compare-button').click();
      await expect(page.locator('table')).toBeVisible();
      await expect(page.locator('tbody tr')).toHaveCount(3);
      await expectNoHorizontalOverflow(page);
      await captureScreenshot(page, viewport, 'group-results');
      await recordAxe(page, `group results ${viewport}`);

      await page.getByRole('button', { name: /^Film/ }).click();
      await expect(page.locator('thead th').nth(0)).toHaveAttribute('aria-sort', 'ascending');
      await captureScreenshot(page, viewport, 'group-sorted');

      await page.locator('#filters-section summary').click();
      await page.locator('#year-from').fill('2003');
      await page.locator('#year-to').fill('2003');
      await expect(page.locator('tbody tr')).toHaveCount(1);
      await expect(page.locator('tbody tr').first()).toContainText('Charlie Meridian');
      await captureScreenshot(page, viewport, 'group-filtered');
      await recordAxe(page, `group filtered ${viewport}`);

      await page.locator('#year-from').fill('2010');
      await page.locator('#year-to').fill('2010');
      await expect(page.locator('#group-zero-filter-state')).toBeVisible();
      await captureScreenshot(page, viewport, 'group-zero-filter');
      await recordAxe(page, `group zero filter ${viewport}`);
      await page.locator('#group-clear-filters-button').click();
      await expect(page.locator('tbody tr')).toHaveCount(3);
      await expect(page.locator('#year-from')).toHaveValue('');

      await page.locator('#overlap-threshold').fill('3');
      await page.locator('#overlap-threshold').blur();
      await expect(page.locator('tbody tr')).toHaveCount(2);
      await captureScreenshot(page, viewport, 'group-threshold');
      await recordAxe(page, `group threshold ${viewport}`);

      await page.locator('#start-over-button').click();
      await expect(page.locator('#group-heading')).toBeFocused();
    }
  });

  test('captures paginated large-table states and asserts page-reset announcements', async ({
    page,
  }) => {
    test.slow();
    await page.goto('group/');
    const csv = generateCsv(1200);
    await page.setInputFiles('#group-multi-files', [
      csvPayload(csv, 'watchlist-a.csv'),
      csvPayload(csv, 'watchlist-b.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled({ timeout: 30_000 });
    await page.locator('#compare-button').click();
    await expect(page.locator('table')).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(500);

    const status = page.getByRole('status');
    const pageStatus = page.locator('.ps-pagination__status');
    const prev = page.locator('#results-prev-page');
    const next = page.locator('#results-next-page');

    await expect(pageStatus).toContainText('Page 1 of 3 · films 1–500 of 1200');
    await expect(prev).toHaveAttribute('aria-disabled', 'true');
    await expect(next).not.toHaveAttribute('aria-disabled', 'true');
    await expectNoHorizontalOverflow(page);
    await captureScreenshot(page, 'desktop-1280x800', 'group-pagination-page1');
    await recordAxe(page, 'group pagination page 1 desktop-1280x800');

    await next.click();
    await expect(pageStatus).toContainText('Page 2 of 3 · films 501–1000 of 1200');
    await expect(status).toContainText('Showing films 501 to 1000 of 1200 (page 2 of 3).');
    await expect(next).toBeFocused();
    await captureScreenshot(page, 'desktop-1280x800', 'group-pagination-page2');
    await recordAxe(page, 'group pagination page 2 desktop-1280x800');

    await page.getByRole('button', { name: /^Film/ }).click();
    await expect(pageStatus).toContainText('Page 1 of 3 · films 1–500 of 1200');
    await expect(status).toContainText('Page reset. Showing films 1 to 500 of 1200 (page 1 of 3).');
    await expect(prev).toHaveAttribute('aria-disabled', 'true');
    await expect(next).not.toHaveAttribute('aria-disabled', 'true');

    await next.click();
    await next.click();
    await expect(pageStatus).toContainText('Page 3 of 3 · films 1001–1200 of 1200');
    await expect(page.locator('tbody tr')).toHaveCount(200);
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    await expect(prev).not.toHaveAttribute('aria-disabled', 'true');

    await page.setViewportSize(MANUAL_CHECK_VIEWPORTS['mobile-390x844']);
    await expectNoHorizontalOverflow(page);
    await captureScreenshot(page, 'mobile-390x844', 'group-pagination-page3');
    await recordAxe(page, 'group pagination page 3 mobile-390x844');
  });

  test('captures 320px reflow and long-filename wrap screenshots', async ({ page }) => {
    await page.setViewportSize(MANUAL_CHECK_VIEWPORTS['narrow-320x640']);
    await page.goto('random/');
    const longName = `${'Very-Long-Watchlist-Export-Name-'.repeat(3)}2026.csv`;
    await page.locator('#random-watchlist-file').setInputFiles({
      name: longName,
      mimeType: 'text/csv',
      buffer: watchlistPayload('valid_small.csv').buffer,
    });
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expect(page.locator('#random-watchlist-file-confirm')).toBeVisible();
    await page.locator('#random-watchlist-file-confirm').check();
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
    await captureScreenshot(page, 'narrow-320x640', 'random-long-filename-picked');
    await recordAxe(page, 'random 320px long filename');
  });

  test('captures reduced-motion and forced-colors variants for visual review', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('random/');
    await page.locator('#random-watchlist-file').setInputFiles(watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
    await captureScreenshot(page, 'desktop-1280x800', 'random-reduced-motion');
    await recordAxe(page, 'random reduced-motion desktop-1280x800');

    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'no-preference' });
    await page.goto('random/');
    await page.locator('#random-watchlist-file').setInputFiles(watchlistPayload('valid_small.csv'));
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
    await captureScreenshot(page, 'desktop-1280x800', 'random-forced-colors');
    await recordAxe(page, 'random forced-colors desktop-1280x800');
  });

  test('captures BYOK request budget guidance and Group enrichment states (real-WASM only)', async ({
    page,
  }) => {
    test.skip(fakeCoreMode, 'BYOK states require the real-WASM build.');

    const mock = await createTmdbMock(page);
    await page.goto('random/');
    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    const largeCsv = [
      'Date,Name,Year,Letterboxd URI',
      ...Array.from(
        { length: 401 },
        (_, index) =>
          `2024-01-01,Synthetic Film ${index},1990,https://boxd.it/syn${String(index).padStart(5, '0')}`,
      ),
    ].join('\n');
    await page.locator('#random-watchlist-file').setInputFiles(csvPayload(`${largeCsv}\n`));
    await expect(page.locator('.stats-summary')).toContainText('Found 401 film(s)');
    await page.locator('#filters-section summary').click();
    await page.locator('#runtime-min').fill('1');
    await page.locator('#pick-button').click();
    await expect(page.locator('#metadata-enrich-notice')).toContainText(
      'limit of 400 unchecked films',
    );
    await expect(page.locator('#metadata-enrich-notice')).toContainText(
      'about 1,200 TMDB requests',
    );
    await expectNoHorizontalOverflow(page);
    await captureScreenshot(page, 'desktop-1280x800', 'random-byok-request-budget');
    await recordAxe(page, 'random BYOK request budget desktop-1280x800');

    const mockGroup = await createTmdbMock(page, { films: GROUP_BYOK_FILMS });
    await page.goto('group/');
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await captureScreenshot(page, 'desktop-1280x800', 'group-byok-no-key');
    await recordAxe(page, 'group BYOK no key desktop-1280x800');

    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#group-metadata-summary')).toContainText(
      'Matched 3 of 3 matched films',
    );
    await expect(page.locator('.results img.film-poster__image')).toHaveCount(3);
    await captureScreenshot(page, 'desktop-1280x800', 'group-byok-enriched');
    await recordAxe(page, 'group BYOK enriched desktop-1280x800');

    await page.locator('#filters-section summary').click();
    await page.locator('#runtime-min').fill('100');
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await expect(page.locator('#filter-match-count')).toContainText(
      '2 of 3 matched film(s) match your filters.',
    );
    await captureScreenshot(page, 'desktop-1280x800', 'group-byok-runtime-filtered');
    await recordAxe(page, 'group BYOK runtime filter desktop-1280x800');
    await page.locator('#reset-filters-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    mock.expectClean();
    mockGroup.expectClean();
  });
});
