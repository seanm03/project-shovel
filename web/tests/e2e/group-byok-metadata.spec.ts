import { expect, test } from '@playwright/test';
import {
  expectAxeClean,
  expectCspMeta,
  expectNoCspViolations,
  expectNoHorizontalOverflow,
  expectSingleStatusRegion,
  installCspMonitor,
} from '../helpers/a11y';
import { generateCsv } from '../helpers/csv';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';
import { createTmdbMock, FAKE_TMDB_TOKEN } from '../helpers/tmdb-mock';

const fakeCoreMode = (process.env.VITE_CORE_MODE ?? 'wasm').toLowerCase() === 'fake';

const GROUP_FILMS = [
  {
    key: 'boxd:ccCC',
    title: 'Charlie Meridian',
    year: 2003,
    tmdbId: 301,
    status: 'matched' as const,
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
    status: 'matched' as const,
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
    status: 'matched' as const,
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

test.describe('Group Watchlist Picker TMDB BYOK metadata (mocked TMDb)', () => {
  test.skip(
    fakeCoreMode,
    'BYOK metadata requires the real-WASM build; fake-mode CI runs metadata.spec.ts.',
  );

  test('auto-enriches shared rows after key activation, keeps fallbacks, and clears cleanly', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page, { films: GROUP_FILMS });
    await installCspMonitor(page);
    await page.goto('group/');
    await expectCspMeta(page);
    await expect(page.locator('#tmdb-key-panel')).toBeVisible();
    const submitBox = await page.locator('#tmdb-key-submit').boundingBox();
    const infoBox = await page.locator('#tmdb-key-info-toggle').boundingBox();
    expect(submitBox && infoBox).toBeTruthy();
    expect(Math.abs((submitBox?.y ?? 0) - (infoBox?.y ?? 0))).toBeLessThanOrEqual(2);
    expect(infoBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(infoBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await expect(page.locator('#tmdb-key-info-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#tmdb-key-disclosure')).toBeHidden();
    await page.locator('#tmdb-key-info-toggle').click();
    await expect(page.locator('#tmdb-key-info-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#tmdb-key-disclosure')).toBeVisible();
    await expect(page.locator('#tmdb-key-input')).toHaveAttribute(
      'aria-describedby',
      'tmdb-key-hint tmdb-key-disclosure tmdb-key-error',
    );
    await page.locator('#tmdb-key-info-toggle').click();
    await expect(page.locator('#tmdb-key-disclosure')).toBeHidden();

    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await expect(page.locator('#group-metadata-results-prompt')).toContainText(
      'Add your TMDB token',
    );
    await expect(page.locator('.results img.film-poster__image')).toHaveCount(0);
    await expect(
      page.locator('.results .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(3);
    expect(mock.requests).toHaveLength(0);

    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#group-metadata-summary')).toContainText(
      'Matched 3 of 3 matched films',
    );
    await expect(page.locator('.ps-film-cell .result-card__director')).toHaveCount(3);
    await expect(page.locator('.ps-film-cell .result-card__overview')).toHaveCount(3);
    await expect(page.locator('.results img.film-poster__image')).toHaveCount(3);
    await expect(page.locator('tbody tr').first()).toContainText('Directed by');
    await expect(page.locator('tbody tr').first()).toContainText('Tagline:');
    await expect(page.locator('tbody tr').first()).toContainText('Synopsis:');
    await expect(page.locator('tbody tr').filter({ hasText: 'Charlie Meridian' })).toContainText(
      'Charlie synopsis.',
    );
    await expect(
      page.locator('.results .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(0);
    expect(mock.requests.filter((request) => request.kind === 'configuration')).toHaveLength(1);
    expect(mock.searchCalls()).toBe(3);
    expect(mock.detailsCalls()).toBe(3);
    mock.expectClean();
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);

    const callsBeforeClear = mock.requests.length;
    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('#tmdb-key-status')).toHaveCount(0);
    await expect(page.locator('.ps-film-cell .result-card__director')).toHaveCount(0);
    await expect(page.locator('.results img.film-poster__image')).toHaveCount(0);
    await expect(
      page.locator('.results .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(3);
    await expect(page.locator('#group-metadata-results-prompt')).toBeVisible();
    expect(mock.requests).toHaveLength(callsBeforeClear);
    const state = await page.evaluate((token) => ({
      htmlHasToken: document.documentElement.outerHTML.includes(token),
      localStorageKeys: localStorage.length,
      sessionStorageKeys: sessionStorage.length,
      cookie: document.cookie,
    }), FAKE_TMDB_TOKEN);
    expect(state).toEqual({
      htmlHasToken: false,
      localStorageKeys: 0,
      sessionStorageKeys: 0,
      cookie: '',
    });
  });

  test('filters enriched shared rows by runtime and genre without new requests and clears on Clear key', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page, { films: GROUP_FILMS });
    await installCspMonitor(page);
    await page.goto('group/');
    await expectCspMeta(page);
    await page.setInputFiles('#group-multi-files', [
      watchlistPayload('group_alice.csv', 'watchlist-alice.csv'),
      watchlistPayload('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(3);

    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#group-metadata-summary')).toContainText(
      'Matched 3 of 3 matched films',
    );
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#genres-trigger')).toBeEnabled();
    const requestsAfterEnrichment = mock.requests.length;

    await page.locator('#filters-section summary').click();
    await expect(page.locator('#metadata-filter-disclosure')).toContainText(
      'no new TMDb requests',
    );
    await page.locator('#runtime-min').fill('100');
    await page.locator('#runtime-max').fill('120');
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await expect(page.locator('tbody tr').nth(0)).toContainText('Charlie Meridian');
    await expect(page.locator('tbody tr').nth(1)).toContainText('Delta Orchard');
    await expect(page.locator('#filter-match-count')).toContainText(
      '2 of 3 matched film(s) match your filters.',
    );
    await expect(page.getByRole('status')).toContainText(
      '2 of 3 matched film(s) match your filters.',
    );
    expect(mock.requests.length).toBe(requestsAfterEnrichment);

    await page.locator('#runtime-min').fill('');
    await page.locator('#runtime-max').fill('');
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await page.locator('#genres-trigger').click();
    await page.locator('#genre-35').check();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody tr').first()).toContainText('Bravo Junction');
    expect(mock.requests.length).toBe(requestsAfterEnrichment);
    await expectSingleStatusRegion(page);
    await expectNoCspViolations(page);
    await expectAxeClean(page);

    await page.setViewportSize({ width: 320, height: 640 });
    await expectNoHorizontalOverflow(page);

    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('#runtime-min')).toBeDisabled();
    await expect(page.locator('#genres-trigger')).toBeDisabled();
    await expect(page.locator('#genre-35')).not.toBeChecked();
    await expect(page.locator('tbody tr')).toHaveCount(3);
    await expect(page.getByRole('status')).toContainText('TMDB token cleared from this page.');
    mock.expectClean();
  });

  test('shows limit guidance with disabled runtime and genre filters and zero TMDb calls above 250 matches', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page, { films: [] });
    await installCspMonitor(page);
    await page.goto('group/');
    await expectCspMeta(page);
    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    const requestsAfterKey = mock.requests.length;

    const csv = generateCsv(251);
    await page.setInputFiles('#group-multi-files', [
      csvPayload(csv, 'watchlist-a.csv'),
      csvPayload(csv, 'watchlist-b.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled({ timeout: 30_000 });
    await page.locator('#compare-button').click();
    await expect(page.locator('#group-metadata-limit')).toBeVisible();
    await expect(page.locator('#runtime-min')).toBeDisabled();
    await expect(page.locator('#genres-trigger')).toBeDisabled();
    await expect(page.locator('#metadata-filter-unavailable')).toContainText(
      'unavailable above the 250-matched-film metadata limit',
    );
    expect(mock.requests.length).toBe(requestsAfterKey);

    await page.locator('#filters-section summary').click();
    await page.locator('#year-from').fill('1950');
    await page.locator('#year-to').fill('1950');
    await expect(page.locator('tbody tr')).toHaveCount(4);
    await expect(page.locator('tbody tr').first()).toContainText('Synthetic Film 0');
    await expect(page.locator('#filter-match-count')).toContainText(
      '4 of 251 matched film(s) match your filters.',
    );
    expect(mock.requests.length).toBe(requestsAfterKey);
    await expectSingleStatusRegion(page);
    await expectNoCspViolations(page);
    await expectAxeClean(page);
    mock.expectClean();
  });
});
