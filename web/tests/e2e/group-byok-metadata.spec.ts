import { expect, test } from '@playwright/test';
import {
  expectAxeClean,
  expectCspMeta,
  expectNoCspViolations,
  expectSingleStatusRegion,
  installCspMonitor,
} from '../helpers/a11y';
import { watchlistPayload } from '../helpers/fixtures';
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
    await expect(page.locator('tbody tr').first()).toContainText('Charlie synopsis.');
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
});
