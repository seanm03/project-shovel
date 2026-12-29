import { expect, test, type Page } from '@playwright/test';
import {
  expectAxeClean,
  expectCspMeta,
  expectNetworkClean,
  expectNoCspViolations,
  expectNoErrorEcho,
  expectNoHorizontalOverflow,
  expectSingleStatusRegion,
  installCspMonitor,
  monitorNetwork,
  type NetworkMonitor,
} from '../helpers/a11y';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';
import { generateCsv } from '../helpers/csv';
import {
  createTmdbMock,
  FAKE_TMDB_TOKEN,
  TMDB_API_ORIGIN,
  TMDB_IMAGE_ORIGIN,
  defaultTmdbFilms,
  type MockTmdbFilm,
  type TmdbMock,
} from '../helpers/tmdb-mock';

const FIRST_DIRECTOR = 'Jane Director';
const FIRST_POSTER = 'https://image.tmdb.org/t/p/w500/first.jpg';
const SECOND_POSTER = 'https://image.tmdb.org/t/p/w500/second.jpg';
const fakeCoreMode = (process.env.VITE_CORE_MODE ?? 'wasm').toLowerCase() === 'fake';

function thirdPartyRequests(
  monitor: NetworkMonitor,
  expectedOrigin: string,
  allowedOrigins: string[],
): string[] {
  const allowed = new Set([expectedOrigin, ...allowedOrigins]);
  return monitor.requests.filter((url) => {
    if (url.startsWith('data:') || url.startsWith('blob:')) {
      return false;
    }
    try {
      return !allowed.has(new URL(url).origin);
    } catch {
      return true;
    }
  });
}

function capturePageLogs(page: Page): { consoleMessages: string[]; pageErrors: string[] } {
  const consoleMessages: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => consoleMessages.push(message.text()));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  return { consoleMessages, pageErrors };
}

async function enterActiveToken(page: Page): Promise<void> {
  await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
  await page.locator('#tmdb-key-submit').click();
  await expect(page.locator('#tmdb-key-status')).toContainText(
    'TMDB token is active for this page session.',
  );
}

async function uploadValidSmall(page: Page): Promise<void> {
  await page.locator('#random-watchlist-file').setInputFiles(watchlistPayload('valid_small.csv'));
  await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
}

async function openFilters(page: Page): Promise<void> {
  await page.locator('#filters-section summary').click();
  await expect(page.locator('#runtime-min')).toBeVisible();
}

async function disableShuffleRandomness(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Math.random = () => 0;
  });
}

async function expectNoTokenPersistence(page: Page, token: string): Promise<void> {
  const state = await page.evaluate((needle) => {
    const input = document.querySelector<HTMLInputElement>('#tmdb-key-input');
    const status = document.querySelector('[role="status"]');
    const storedValues: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key !== null) {
        storedValues.push(`${key}:${localStorage.getItem(key) ?? ''}`);
      }
    }
    return {
      htmlHasToken: document.documentElement.outerHTML.includes(needle),
      inputValue: input?.value ?? null,
      statusText: status?.textContent ?? '',
      localStorageHasToken: storedValues.some((value) => value.includes(needle)),
      sessionKeyStored: storedValues.some((value) => value.includes('project-shovel.tmdb-session')),
      sessionStorageKeys: sessionStorage.length,
      cookie: document.cookie,
      urlHasToken: window.location.href.includes(needle),
    };
  }, token);
  expect(state.htmlHasToken).toBe(false);
  expect(state.inputValue).toBe('');
  expect(state.statusText).not.toContain(token);
  expect(state.localStorageHasToken).toBe(false);
  expect(state.sessionKeyStored).toBe(false);
  expect(state.sessionStorageKeys).toBe(0);
  expect(state.cookie).toBe('');
  expect(state.urlHasToken).toBe(false);
}

async function expectSettledClean(mock: TmdbMock, page: Page): Promise<void> {
  mock.expectClean();
  await expectNoCspViolations(page);
  await expectSingleStatusRegion(page);
  await expectNoErrorEcho(page);
}

test.describe('Random Movie Picker TMDB BYOK metadata (mocked TMDb)', () => {
  test.skip(
    fakeCoreMode,
    'BYOK metadata requires the real-WASM build; fake-mode CI only runs metadata.spec.ts.',
  );

  test('key entry rejects malformed and unauthorized tokens, clears cleanly, and keeps CSV-only picking usable', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    const logs = capturePageLogs(page);
    await page.goto('random/');
    await expectCspMeta(page);

    await expect(page.locator('#tmdb-key-panel')).toBeVisible();
    await expect(page.locator('#tmdb-key-submit')).toBeDisabled();
    await page.locator('#tmdb-key-input').fill('   ');
    await expect(page.locator('#tmdb-key-submit')).toBeDisabled();

    await page.locator('#tmdb-key-input').fill('x'.repeat(1_025));
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-error')).toContainText('too long');
    await expect(page.locator('.error-summary')).toContainText('too long');
    expect(mock.requests).toHaveLength(0);

    mock.options.configurationStatus = 401;
    await page.locator('#tmdb-key-input').fill(`  ${FAKE_TMDB_TOKEN}  `);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-error')).toContainText('TMDB rejected this token');
    await expect(page.locator('.error-summary')).toBeFocused();
    await expect(page.locator('.error-summary a')).toHaveAttribute('href', '#tmdb-key-input');
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].kind).toBe('configuration');
    expect(monitor.badStatuses).toEqual([`401 ${TMDB_API_ORIGIN}/3/configuration`]);
    await expect(page.locator('#tmdb-key-input')).toHaveValue('');
    await expectSettledClean(mock, page);

    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('.error-summary')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-clear')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-status')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-error')).toBeHidden();
    await expect(page.locator('[role="status"]')).toContainText('TMDB token cleared from this page.');
    expect(mock.requests).toHaveLength(1);

    await uploadValidSmall(page);
    await openFilters(page);
    await expect(page.locator('#runtime-min')).toBeDisabled();
    await expect(page.locator('#genres-trigger')).toBeDisabled();
    await expect(page.locator('#metadata-filter-unavailable')).toContainText(
      'Enter your TMDB API Read Access Token',
    );
    await expect(page.locator('#metadata-results-prompt')).toContainText('Add your TMDB token');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expect(page.locator('.result-card__director')).toHaveCount(0);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(1);
    expect(mock.requests).toHaveLength(1);
    expect(
      monitor.requests.filter((url) => new URL(url).pathname.startsWith('/api/')),
    ).toEqual([]);
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN])).toEqual([]);
    expect(logs.consoleMessages.some((message) => message.includes(FAKE_TMDB_TOKEN))).toBe(false);
    expect(logs.pageErrors).toEqual([]);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    await expectSettledClean(mock, page);
  });

  test('with an active token a pick enriches automatically via Bearer-only GETs with no CSV upload, leaks, or token in URLs', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    const logs = capturePageLogs(page);
    const requestMethods: string[] = [];
    page.on('request', (request) => requestMethods.push(`${request.method()} ${request.url()}`));

    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    expect(mock.requests).toHaveLength(1);
    await uploadValidSmall(page);
    await expect(page.locator('#metadata-results-disclosure')).toContainText('picked films');
    expect(mock.searchCalls()).toBe(0);
    expect(mock.detailsCalls()).toBe(0);

    await page.locator('#sample-count').fill('5');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(5);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expect(page.locator('.result-card__director')).toHaveCount(5);
    await expect(page.locator('.result-card__tagline')).toHaveCount(5);
    await expect(page.locator('.result-card__overview')).toHaveCount(5);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(5);
    for (const text of [
      'Directed by Jane Director',
      'Directed by Second Director',
      'Directed by Third Director',
      'Directed by Fourth Director',
      'Directed by Fifth Director',
      'First tagline.',
      'Second tagline.',
      'Third tagline.',
      'Fourth tagline.',
      'Fifth tagline.',
      'First synopsis.',
      'Second synopsis.',
      'Third synopsis.',
      'Fourth synopsis.',
      'Fifth synopsis.',
    ]) {
      await expect(page.locator('.results').getByText(text).first()).toBeVisible();
    }
    const posterSources = await page
      .locator('.result-card img.film-poster__image')
      .evaluateAll((images) => images.map((image) => image.getAttribute('src')).sort());
    expect(posterSources).toEqual(
      [
        'first.jpg',
        'second.jpg',
        'third.jpg',
        'fourth.jpg',
        'fifth.jpg',
      ]
        .map((name) => `https://image.tmdb.org/t/p/w500/${name}`)
        .sort(),
    );

    expect(mock.searchCalls()).toBe(5);
    expect(mock.detailsCalls()).toBe(5);
    const kinds = mock.requests.map((request) => request.kind);
    expect(kinds.filter((kind) => kind === 'configuration')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'search')).toHaveLength(5);
    expect(kinds.filter((kind) => kind === 'details')).toHaveLength(5);
    for (const request of mock.requests) {
      expect(request.method).toBe('GET');
      expect(request.body).toBe('');
      expect(request.url).not.toContain(FAKE_TMDB_TOKEN);
      expect(request.params.api_key).toBeUndefined();
      expect(Object.values(request.params)).not.toContain(FAKE_TMDB_TOKEN);
      expect(request.url).not.toContain('boxd.it');
      expect(request.url).not.toContain('Date');
      expect(request.url).not.toContain('watchlist');
    }
    expect(
      requestMethods.filter(
        (entry) => !entry.startsWith('GET ') && !entry.startsWith('OPTIONS '),
      ),
    ).toEqual([]);
    expect(
      monitor.requests.filter((url) => new URL(url).pathname.startsWith('/api/')),
    ).toEqual([]);
    expect(
      monitor.requests.filter((url) => url.includes('valid_small') || url.includes('boxd.it')),
    ).toEqual([]);
    const origin = new URL(page.url()).origin;
    expectNetworkClean(monitor, { origin, allowOrigins: [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN] });
    await expect
      .poll(
        () => monitor.requests.filter((url) => new URL(url).origin === TMDB_IMAGE_ORIGIN).length,
      )
      .toBeGreaterThanOrEqual(1);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    await expectSettledClean(mock, page);

    const settledRequests = mock.requests.length;
    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('#tmdb-key-status')).toHaveCount(0);
    await expect(page.locator('.result-card__director')).toHaveCount(0);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(5);
    await page.waitForTimeout(250);
    expect(mock.requests).toHaveLength(settledRequests);
    expect(logs.consoleMessages.some((message) => message.includes(FAKE_TMDB_TOKEN))).toBe(false);
    expect(logs.pageErrors).toEqual([]);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    await expectNoCspViolations(page);
  });

  test('Runtime and Genres check candidates lazily during Pick, stop once enough match, and cache checked lookups', async ({
    page,
  }) => {
    await disableShuffleRandomness(page);
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);
    await openFilters(page);
    await expect(page.locator('#metadata-filter-disclosure')).toContainText('250');
    await expect(page.locator('#metadata-filter-disclosure')).toContainText(
      'directly from your browser',
    );
    await expect(page.locator('#metadata-filter-disclosure')).toContainText(
      'cached for this watchlist and saved in this browser',
    );
    await expect(page.locator('#metadata-filter-disclosure')).toContainText('6 months');
    await expect(page.locator('#metadata-results-disclosure')).toContainText(
      'does not log these requests',
    );
    await expect(page.locator('#metadata-results-disclosure')).toContainText(
      'candidate results are saved in this browser',
    );
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#genres-trigger')).toBeEnabled();

    await page.locator('#year-from').fill('2001');
    await page.locator('#year-to').fill('2004');
    await expect(page.locator('#filter-match-count')).toContainText(
      '4 of 5 film(s) match your filters.',
    );
    await page.waitForTimeout(450);
    expect(mock.searchCalls()).toBe(0);
    expect(mock.detailsCalls()).toBe(0);
    expect(mock.requests).toHaveLength(1);

    await page.locator('#runtime-min').fill('95');
    await page.waitForTimeout(350);
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    expect(mock.searchCalls()).toBe(0);
    expect(mock.detailsCalls()).toBe(0);
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('#metadata-match-summary')).toContainText(
      'Matched 1 of 1 checked candidate films',
    );
    await expect(page.locator('#metadata-match-summary')).toContainText('errors 0');
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toContainText('Second Wind');
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(1);
    expect(
      mock.requests.filter((request) => request.kind === 'search')[0]?.params.query,
    ).toBe('second wind');

    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#filter-match-count')).toContainText(
      '4 of 5 film(s) match your filters.',
    );
    await page.locator('#genres-trigger').click();
    await page.locator('#genre-28').check();
    await expect(page.locator('#genres-trigger')).toContainText('1 genre selected');
    await expect(page.locator('#filter-match-count')).toContainText(
      '4 of 5 film(s) match your filters.',
    );
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(1);

    // Runtime >= 95 with Action (28) matches only First Light; finding it needs every candidate.
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toContainText('First Light');
    await expect(page.locator('#metadata-match-summary')).toContainText(
      'Matched 4 of 4 checked candidate films',
    );
    await expect(page.locator('#filter-match-count')).toContainText(
      '1 of 5 film(s) match your filters.',
    );
    await expect(page.locator('.result-card__director')).toContainText(FIRST_DIRECTOR);
    await expect(page.locator('.result-card__tagline')).toContainText('First tagline.');
    await expect(page.locator('.result-card__overview')).toContainText('Synopsis:');
    await expect(page.locator('.result-card__overview')).toContainText('First synopsis.');
    await expect(page.locator('.result-card img.film-poster__image')).toHaveAttribute(
      'src',
      FIRST_POSTER,
    );
    const searchQueries = mock.requests
      .filter((request) => request.kind === 'search')
      .map((request) => request.params.query)
      .sort();
    expect(searchQueries).toEqual(['first light', 'fourth estate', 'second wind', 'third coast']);
    expect(mock.requests.filter((request) => request.kind === 'search')).toHaveLength(4);
    expect(mock.requests.filter((request) => request.kind === 'details')).toHaveLength(4);
    expect(
      mock.requests
        .filter((request) => request.kind === 'details')
        .every((request) => !request.url.includes('/movie/105?')),
    ).toBe(true);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    mock.expectClean();
    expectNetworkClean(monitor, {
      origin: new URL(page.url()).origin,
      allowOrigins: [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN],
    });
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN])).toEqual([]);
    await expectNoCspViolations(page);
  });

  test('saves lazy candidate metadata per Letterboxd export username, reuses it after reload and updated exports, and clears it with the Clear key option', async ({
    page,
  }) => {
    await disableShuffleRandomness(page);
    const films: MockTmdbFilm[] = [
      ...defaultTmdbFilms(),
      {
        key: 'boxd:ff06',
        title: 'Sixth Sense',
        year: 2005,
        tmdbId: 106,
        status: 'matched',
        metadata: {
          runtime_minutes: 120,
          genres: [{ id: 18, name: 'Drama' }],
          director: 'Sixth Director',
          tagline: null,
          overview: 'Sixth synopsis.',
          poster_path: '/sixth.jpg',
        },
      },
    ];
    const mock = await createTmdbMock(page, { films });
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    const aliceFile = 'letterboxd-alice-2026-12-29-13.50.00.csv';
    await page
      .locator('#random-watchlist-file')
      .setInputFiles(watchlistPayload('valid_small.csv', aliceFile));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#random-watchlist-file-confirm').check();
    await openFilters(page);
    await page.locator('#year-from').fill('2001');
    await page.locator('#year-to').fill('2004');
    await page.locator('#runtime-min').fill('95');
    await page.waitForTimeout(450);
    await page.locator('#pick-button').click();
    await expect(page.locator('#result-heading-0')).toContainText('Second Wind');
    await expect(page.locator('#metadata-match-summary')).toContainText(
      'Matched 1 of 1 checked candidate films',
    );
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(1);
    await expect(page.locator('#random-metadata-cache-status')).toContainText(
      'Saved TMDB metadata for this watchlist (1 checked film',
    );
    await expect(page.locator('#clear-saved-metadata-button')).toBeVisible();
    const savedRecord = await page.evaluate(() =>
      localStorage.getItem('project-shovel.watchlist-metadata.v1'),
    );
    expect(savedRecord).toContain('"id":"username:alice"');
    expect(savedRecord).not.toContain(FAKE_TMDB_TOKEN);
    expect(savedRecord).not.toContain('Date,Name,Year');

    await page.reload();
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#random-watchlist-file-confirm').check();
    await enterActiveToken(page);
    await expect(page.locator('#random-metadata-cache-status')).toContainText(
      'Saved TMDB metadata for this watchlist (1 checked film',
    );
    await openFilters(page);
    await page.locator('#runtime-min').fill('95');
    await page.waitForTimeout(450);
    await page.locator('#pick-button').click();
    await expect(page.locator('#result-heading-0')).toContainText('Second Wind');
    await expect(page.locator('.result-card__director')).toContainText('Second Director');
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(1);

    await page.locator('#random-watchlist-file').setInputFiles(
      csvPayload(
        'Date,Name,Year,Letterboxd URI\n2024-01-06,Second Wind,2002,https://boxd.it/bb02\n2024-01-10,Sixth Sense,2005,https://boxd.it/ff06\n',
        'letterboxd-alice-2027-01-15-09.10.11.csv',
      ),
    );
    await expect(page.locator('.stats-summary')).toContainText('Found 2 film(s)');
    await page.locator('#random-watchlist-file-confirm').check();
    await openFilters(page);
    await page.locator('#runtime-min').fill('95');
    await page.waitForTimeout(450);
    await page.locator('#pick-button').click();
    await expect(page.locator('#result-heading-0')).toContainText('Sixth Sense');
    expect(mock.searchCalls()).toBe(2);
    expect(mock.detailsCalls()).toBe(2);
    await expect(page.locator('#random-metadata-cache-status')).toContainText(
      '(2 checked films',
    );
    const updatedRecord = await page.evaluate(() =>
      localStorage.getItem('project-shovel.watchlist-metadata.v1'),
    );
    expect(updatedRecord).toContain('boxd:bb02');
    expect(updatedRecord).toContain('boxd:ff06');

    await page
      .locator('#random-watchlist-file')
      .setInputFiles(watchlistPayload('valid_small.csv', 'letterboxd-bob-2026-12-29-13.50.00.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#random-watchlist-file-confirm').check();
    await openFilters(page);
    await page.locator('#runtime-min').fill('95');
    await page.waitForTimeout(450);
    await page.locator('#pick-button').click();
    await expect(page.locator('#result-heading-0')).toContainText('Second Wind');
    expect(mock.searchCalls()).toBe(3);
    expect(mock.detailsCalls()).toBe(3);
    const multiRecord = await page.evaluate(() =>
      localStorage.getItem('project-shovel.watchlist-metadata.v1'),
    );
    expect(multiRecord).toContain('"id":"username:alice"');
    expect(multiRecord).toContain('"id":"username:bob"');

    const clearOption = page.locator('#tmdb-key-clear-metadata');
    await expect(clearOption).toBeVisible();
    await expect(clearOption).not.toBeChecked();
    await clearOption.check();
    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('[role="status"]')).toContainText(
      'TMDB token cleared from this page. Saved watchlist metadata was also cleared from this browser.',
    );
    await expect
      .poll(async () =>
        page.evaluate(() =>
          localStorage.getItem('project-shovel.watchlist-metadata.v1'),
        ),
      )
      .toBeNull();
    await expect(page.locator('#clear-saved-metadata-button')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-clear-metadata')).toHaveCount(0);
    await expectSettledClean(mock, page);
    expectNetworkClean(monitor, {
      origin: new URL(page.url()).origin,
      allowOrigins: [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN],
    });
  });

  test('more than 250 candidates shows limit guidance with zero API requests while results-only enrichment still works for a later pick', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    const largeCsv = [
      'Date,Name,Year,Letterboxd URI',
      '2024-01-05,First Light,2001,https://boxd.it/aa01',
      ...Array.from(
        { length: 260 },
        (_, index) =>
          `2024-01-01,Synthetic Film ${index},1990,https://boxd.it/syn${String(index).padStart(5, '0')}`,
      ),
    ].join('\n');

    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await page.locator('#random-watchlist-file').setInputFiles(csvPayload(`${largeCsv}\n`));
    await expect(page.locator('.stats-summary')).toContainText('Found 261 film(s)');
    await openFilters(page);
    await page.locator('#runtime-min').fill('1');
    await page.waitForTimeout(300);
    await expect(page.locator('#metadata-enrich-notice')).toHaveCount(0);
    expect(mock.requests.filter((request) => request.kind === 'configuration')).toHaveLength(1);
    expect(mock.searchCalls()).toBe(0);
    expect(mock.detailsCalls()).toBe(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#pick-button')).toBeEnabled();
    await page.locator('#pick-button').click();
    const notice = page.locator('#metadata-enrich-notice');
    await expect(notice).toContainText('limited to 250 candidate films (261 match your filters)');
    await expect(notice).toContainText('Narrow your filters');
    await expect(page.locator('#metadata-enrich-retry')).toBeVisible();
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#runtime-min')).toHaveValue('1');
    await expect(page.locator('#genres-trigger')).toBeEnabled();
    await expect(page.locator('#metadata-filter-unavailable')).toHaveCount(0);
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    await expect(page.locator('.result-card')).toHaveCount(0);
    expect(mock.searchCalls()).toBe(0);
    expect(mock.detailsCalls()).toBe(0);

    await page.reload();
    await expectCspMeta(page);
    await enterActiveToken(page);
    await page.locator('#random-watchlist-file').setInputFiles(csvPayload(`${largeCsv}\n`));
    await expect(page.locator('.stats-summary')).toContainText('Found 261 film(s)');
    await openFilters(page);
    await page.locator('#year-from').fill('2001');
    await page.locator('#year-to').fill('2001');
    await expect(page.locator('#filter-match-count')).toContainText(
      '1 of 261 film(s) match your filters.',
    );
    await page.waitForTimeout(200);
    expect(mock.searchCalls()).toBe(0);
    expect(mock.detailsCalls()).toBe(0);
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toContainText('First Light');
    await expect(page.locator('.result-card__director')).toContainText(FIRST_DIRECTOR);
    await expect(page.locator('.result-card__tagline')).toContainText('First tagline.');
    await expect(page.locator('.result-card__overview')).toContainText('First synopsis.');
    await expect(page.locator('.result-card img.film-poster__image')).toHaveAttribute(
      'src',
      FIRST_POSTER,
    );
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(1);
    const resultSearch = mock.requests.find((request) => request.kind === 'search');
    expect(resultSearch?.params.query).toBe('first light');
    expect(resultSearch?.params.year).toBe('2001');
    mock.expectClean();
    expectNetworkClean(monitor, {
      origin: new URL(page.url()).origin,
      allowOrigins: [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN],
    });
    await expectSettledClean(mock, page);
  });

  test('without an active token the default page makes zero external requests, disables Runtime/Genres, and keeps deterministic posters', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await expect(page.locator('#tmdb-key-panel')).toBeVisible();
    await expect(page.locator('#tmdb-key-input')).toHaveAttribute('type', 'password');
    await expect(page.locator('#tmdb-key-submit')).toBeDisabled();
    await expect(page.locator('#metadata-results-opt-in')).toHaveCount(0);
    await expect(page.locator('#metadata-filter-opt-in')).toHaveCount(0);
    await uploadValidSmall(page);
    await openFilters(page);
    await expect(page.locator('#runtime-min')).toBeDisabled();
    await expect(page.locator('#runtime-max')).toBeDisabled();
    await expect(page.locator('#genres-trigger')).toBeDisabled();
    await expect(page.locator('#metadata-filter-unavailable')).toContainText(
      'Enter your TMDB API Read Access Token',
    );
    await expect(page.locator('#metadata-results-prompt')).toContainText('Add your TMDB token');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('.result-card img')).toHaveCount(0);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(1);
    await expect(page.locator('.result-card__director')).toHaveCount(0);
    await expect(page.locator('#results-metadata-loading')).toHaveCount(0);
    expect(mock.requests).toHaveLength(0);
    expect(monitor.requests.some((url) => url.startsWith(TMDB_API_ORIGIN))).toBe(false);
    expect(monitor.requests.some((url) => url.startsWith(TMDB_IMAGE_ORIGIN))).toBe(false);
    expectNetworkClean(monitor, { origin: new URL(page.url()).origin });
    await expectSettledClean(mock, page);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
  });

  test('validation rate limits with and without Retry-After and 5xx failures show transient notices, then recover on retry', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);

    mock.options.configurationStatus = 429;
    mock.options.configurationHeaders = { 'retry-after': '7' };
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-notice')).toContainText('rate limiting');
    await expect(page.locator('#tmdb-key-notice')).toContainText('7 second(s)');
    await expect(page.locator('#tmdb-key-retry')).toBeVisible();
    await expect(page.locator('#tmdb-key-clear')).toBeVisible();
    await expect(page.locator('#tmdb-key-error')).toBeHidden();
    await expect(page.locator('.error-summary')).toHaveCount(0);
    await expect(page.locator('[role="status"]')).toContainText('Try again in 7 second(s).');
    await expect(page.locator('#tmdb-key-input')).toHaveValue('');
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    expect(mock.requests).toHaveLength(1);

    mock.options.configurationHeaders = {};
    await page.locator('#tmdb-key-retry').click();
    await expect(page.locator('#tmdb-key-notice')).toContainText(
      'Wait a moment, then retry token validation.',
    );
    await expect(page.locator('#tmdb-key-retry')).toBeVisible();
    expect(mock.requests).toHaveLength(2);

    mock.options.configurationStatus = 500;
    await page.locator('#tmdb-key-retry').click();
    await expect(page.locator('#tmdb-key-notice')).toContainText(
      'could not be reached to verify the token. Retry validation or clear the key.',
    );
    await expect(page.locator('#tmdb-key-retry')).toBeVisible();
    expect(mock.requests).toHaveLength(3);

    mock.options.configurationStatus = 200;
    await page.locator('#tmdb-key-retry').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#tmdb-key-retry')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-notice')).toHaveCount(0);
    expect(mock.requests).toHaveLength(4);
    expect(monitor.badStatuses).toEqual([
      `429 ${TMDB_API_ORIGIN}/3/configuration`,
      `429 ${TMDB_API_ORIGIN}/3/configuration`,
      `500 ${TMDB_API_ORIGIN}/3/configuration`,
    ]);
    expect(monitor.failed).toEqual([]);
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN])).toEqual([]);
    expect(monitor.requests.filter((url) => url.includes(FAKE_TMDB_TOKEN))).toEqual([]);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    await expectSettledClean(mock, page);
  });

  test('results enrichment 429 and 5xx failures are non-blocking, show one retry notice, fall back to deterministic posters, and recover', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);

    mock.options.detailsFailures.set(1, { status: 429, headers: { 'retry-after': '2' } });
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#results-metadata-notice')).toContainText('rate limiting');
    await expect(page.locator('#results-metadata-notice')).toContainText(
      'Try again in 2 second(s).',
    );
    await expect(page.locator('#results-metadata-notice')).toContainText(
      'Retry to look them up again.',
    );
    await expect(page.locator('#results-metadata-retry')).toBeVisible();
    await expect(page.locator('#results-metadata-loading')).toHaveCount(0);
    await expect(page.locator('.result-card__director')).toHaveCount(0);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expect(page.locator('[role="status"]')).toContainText('Picked 1 film(s)');
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(1);

    await page.locator('#results-metadata-retry').click();
    await expect(page.locator('#results-metadata-notice')).toContainText(
      /Try again in [12] second\(s\)\./,
    );
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(1);

    mock.options.detailsFailures.set(2, { status: 500 });
    await page.waitForTimeout(2200);
    await page.locator('#results-metadata-retry').click();
    await expect(page.locator('#results-metadata-notice')).toContainText(
      'TMDB metadata is unavailable. Retry to look them up again.',
    );
    await expect(page.locator('.result-card__director')).toHaveCount(0);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(1);
    expect(mock.searchCalls()).toBe(2);
    expect(mock.detailsCalls()).toBe(2);

    mock.options.detailsFailures.clear();
    await page.locator('#results-metadata-retry').click();
    await expect(page.locator('.result-card__director')).toHaveCount(1);
    await expect(page.locator('#results-metadata-notice')).toHaveCount(0);
    await expect(page.locator('#results-metadata-loading')).toHaveCount(0);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveAttribute(
      'src',
      /^https:\/\/image\.tmdb\.org\/t\/p\/w500\//,
    );
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(0);
    expect(mock.searchCalls()).toBe(3);
    expect(mock.detailsCalls()).toBe(3);
    expect(monitor.badStatuses).toEqual([
      `429 ${mock.requests.find((request) => request.kind === 'details')?.url ?? ''}`,
      `500 ${mock.requests.filter((request) => request.kind === 'details')[1]?.url ?? ''}`,
    ]);
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN])).toEqual([]);
    expect(monitor.failed).toEqual([]);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    await expectSettledClean(mock, page);
  });

  test('results enrichment timeout is non-blocking and a retry recovers after the delayed response', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mock.options.detailsGates.set(1, gate);
    try {
      await page.locator('#pick-button').click();
      await expect(page.locator('.result-card')).toHaveCount(1);
      await expect(page.locator('#results-metadata-loading')).toBeVisible();
      await expect(page.locator('#results-metadata-notice')).toContainText(
        'Some film details could not be loaded. Retry to look them up again.',
        { timeout: 10_000 },
      );
      await expect(page.locator('#results-metadata-retry')).toBeVisible();
      await expect(page.locator('#results-metadata-loading')).toHaveCount(0);
      await expect(page.locator('.result-card__director')).toHaveCount(0);
      await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
      await expect(
        page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
      ).toHaveCount(1);
      await expect(page.locator('#result-heading-0')).toBeFocused();
      await expectSingleStatusRegion(page);
      await expectNoErrorEcho(page);
      expect(mock.searchCalls()).toBe(1);
      expect(mock.detailsCalls()).toBe(1);
    } finally {
      release();
      mock.options.detailsGates.delete(1);
    }

    await page.locator('#results-metadata-retry').click();
    await expect(page.locator('.result-card__director')).toHaveCount(1);
    await expect(page.locator('#results-metadata-notice')).toHaveCount(0);
    await expect(page.locator('.result-card img.film-poster__image')).toBeVisible();
    expect(mock.searchCalls()).toBe(2);
    expect(mock.detailsCalls()).toBe(2);
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN])).toEqual([]);
    expect(monitor.failed.length).toBeGreaterThan(0);
    expect(
      monitor.failed.every((entry) => {
        const url = entry.split(' (')[0] ?? '';
        try {
          return new URL(url).origin === TMDB_API_ORIGIN;
        } catch {
          return false;
        }
      }),
    ).toBe(true);
    expect(monitor.badStatuses).toEqual([]);
    mock.expectClean();
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
  });

  test('a mid-run 401 clears the token, shows the static invalid-key error, and keeps CSV-only picking usable without request storms', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);
    mock.options.searchFailures.set(1, { status: 401 });
    await page.locator('#pick-button').click();

    await expect(page.locator('#tmdb-key-error')).toContainText('TMDB rejected this token');
    await expect(page.locator('.error-summary')).toContainText('TMDB rejected this token');
    await expect(page.locator('.error-summary')).toBeFocused();
    await expect(page.locator('.error-summary a')).toHaveAttribute('href', '#tmdb-key-input');
    await expect(page.locator('#tmdb-key-clear')).toBeVisible();
    await expect(page.locator('#tmdb-key-retry')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-status')).toHaveCount(0);
    await expect(page.locator('[role="status"]')).toContainText(
      'TMDB metadata is now off because the token was rejected.',
    );
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(1);
    await expect(page.locator('#results-metadata-loading')).toHaveCount(0);
    await expect(page.locator('#results-metadata-notice')).toHaveCount(0);
    await expect(page.locator('#metadata-results-disclosure')).toHaveCount(0);
    await expect(page.locator('#metadata-results-prompt')).toBeVisible();
    await expect(page.locator('#tmdb-key-input')).toHaveValue('');
    expect(mock.requests.filter((request) => request.kind === 'configuration')).toHaveLength(1);
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(0);
    expect(mock.requests).toHaveLength(2);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);

    await page.locator('#roll-again-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#roll-again-button')).toBeFocused();
    await page.waitForTimeout(300);
    expect(mock.searchCalls()).toBe(1);
    expect(mock.detailsCalls()).toBe(0);
    expect(mock.requests).toHaveLength(2);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);

    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('.error-summary')).toHaveCount(0);
    await expect(page.locator('#metadata-results-prompt')).toBeVisible();
    await expect(page.locator('[role="status"]')).toContainText('TMDB token cleared from this page.');
    expect(monitor.badStatuses).toHaveLength(1);
    expect(monitor.badStatuses[0]).toMatch(
      /^401 https:\/\/api\.themoviedb\.org\/3\/search\/movie\?/,
    );
    expect(monitor.failed).toEqual([]);
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN])).toEqual([]);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    mock.expectClean();
  });

  test('partial candidate and result detail errors disable filters, expose Retry, and recover once the failed title is fixed', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    const failing = mock.options.films.find((film) => film.key === 'boxd:cc03');
    expect(failing).toBeDefined();
    if (!failing) {
      return;
    }
    failing.status = 'error';
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);
    await openFilters(page);
    await page.locator('#sample-count').fill('2');
    await page.locator('#genres-trigger').click();
    await page.locator('#genre-28').check();
    await page.waitForTimeout(300);
    expect(mock.searchCalls()).toBe(0);
    expect(mock.detailsCalls()).toBe(0);
    await page.locator('#pick-button').click();
    const candidateNotice = page.locator('#metadata-enrich-notice');
    await expect(candidateNotice).toContainText('Some film details could not be loaded.');
    await expect(candidateNotice).toContainText(
      'Retry to load metadata before picking with Runtime and genre filters.',
    );
    await expect(page.locator('#metadata-enrich-retry')).toBeVisible();
    await expect(page.locator('#metadata-enrich-progress')).toHaveCount(0);
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#genres-trigger')).toBeEnabled();
    await expect(page.locator('#genre-28')).toBeChecked();
    await expect(page.locator('.result-card')).toHaveCount(0);
    expect(mock.searchCalls()).toBeGreaterThan(0);
    expect(mock.detailsCalls()).toBeGreaterThan(0);

    failing.status = 'matched';
    await page.locator('#metadata-enrich-retry').click();
    await expect(page.locator('.result-card')).toHaveCount(2);
    await expect(page.locator('#metadata-match-summary')).toContainText('checked candidate films');
    await expect(page.locator('#metadata-match-summary')).toContainText('errors 0');
    await expect(candidateNotice).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#metadata-enrich-retry')).toHaveCount(0);

    await page.locator('#tmdb-key-clear').click();
    await enterActiveToken(page);
    failing.status = 'error';
    mock.options.detailsFailures.clear();
    await page.locator('#sample-count').fill('5');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(5);
    await expect(page.locator('#results-metadata-notice')).toContainText(
      'Some film details could not be loaded. Retry to look them up again.',
    );
    await expect(page.locator('#results-metadata-retry')).toBeVisible();
    await expect(page.locator('.result-card__director')).toHaveCount(4);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(4);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(1);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);

    failing.status = 'matched';
    await page.locator('#results-metadata-retry').click();
    await expect(page.locator('.result-card__director')).toHaveCount(5);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(5);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(0);
    await expect(page.locator('#results-metadata-notice')).toHaveCount(0);
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN])).toEqual([]);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    mock.expectClean();
  });

  test('cancelling candidate enrichment mid-run shows Retry, keeps selections, and retries the pick', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);
    await openFilters(page);

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mock.options.searchGates.set(1, gate);
    try {
      await page.locator('#runtime-min').fill('1');
      await page.waitForTimeout(300);
      expect(mock.searchCalls()).toBe(0);
      expect(mock.detailsCalls()).toBe(0);
      await page.locator('#pick-button').click();
      await expect(page.locator('#metadata-enrich-progress')).toContainText(
        '0 of 5 candidate films',
      );
      await expect(page.locator('#runtime-min')).toHaveValue('1');
      await page.locator('#metadata-enrich-cancel').click();
      await expect(page.locator('#metadata-enrich-notice')).toContainText(
        'Metadata enrichment was cancelled.',
      );
      await expect(page.locator('#metadata-enrich-notice')).toContainText(
        'Retry to load metadata before picking with Runtime and genre filters.',
      );
      await expect(page.locator('#metadata-enrich-retry')).toBeVisible();
      await expect(page.locator('#metadata-enrich-progress')).toHaveCount(0);
      await expect(page.locator('#runtime-min')).toBeEnabled();
      await expect(page.locator('#runtime-min')).toHaveValue('1');
      await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
      const searchAfterCancel = mock.searchCalls();
      const detailsAfterCancel = mock.detailsCalls();
      await page.waitForTimeout(250);
      expect(mock.searchCalls()).toBe(searchAfterCancel);
      expect(mock.detailsCalls()).toBe(detailsAfterCancel);
      expect(searchAfterCancel).toBeLessThanOrEqual(5);
      expect(detailsAfterCancel).toBeLessThanOrEqual(4);
    } finally {
      release();
      mock.options.searchGates.delete(1);
    }

    await page.locator('#metadata-enrich-retry').click();
    await expect(page.locator('#metadata-match-summary')).toContainText(
      'Matched 1 of 1 checked candidate films',
    );
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#metadata-enrich-notice')).toHaveCount(0);
    await expect(page.locator('#metadata-enrich-progress')).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#metadata-enrich-cancel')).toHaveCount(0);
    await page.locator('#runtime-min').fill('95');
    await expect(page.locator('#filter-match-count')).toContainText(
      '5 of 5 film(s) match your filters.',
    );
    mock.expectClean();
    expect(
      thirdPartyRequests(monitor, new URL(page.url()).origin, [
        TMDB_API_ORIGIN,
        TMDB_IMAGE_ORIGIN,
      ]),
    ).toEqual([]);
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
  });

  test('CSV-native filter changes drop in-flight enrichment without locking controls and re-enrich on the next Pick', async ({
    page,
  }) => {
    await disableShuffleRandomness(page);
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);
    await openFilters(page);

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mock.options.searchGates.set(1, gate);
    try {
      await page.locator('#runtime-min').fill('1');
      await page.waitForTimeout(250);
      expect(mock.searchCalls()).toBe(0);
      await page.locator('#pick-button').click();
      await expect(page.locator('#metadata-enrich-progress')).toBeVisible();
      await expect.poll(() => mock.searchCalls()).toBe(1);
      await expect(page.locator('#runtime-min')).toHaveValue('1');

      const beforeYearChange = mock.requests.length;
      await page.locator('#year-from').fill('2003');
      await page.locator('#year-to').fill('2004');
      await expect(page.locator('#pick-button')).toBeEnabled();
      await expect(page.locator('#runtime-min')).toHaveValue('1');
      await expect(page.locator('#runtime-min')).toBeEnabled();
      await expect(page.locator('#metadata-enrich-notice')).toHaveCount(0);
      await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
      await expect(page.locator('#filter-match-count')).toContainText(
        '2 of 5 film(s) match your filters.',
      );
      expect(mock.requests.length).toBe(beforeYearChange);
      expect(mock.searchCalls()).toBe(1);

      await page.locator('#pick-button').click();
      await expect(page.locator('#metadata-match-summary')).toContainText(
        'Matched 1 of 1 checked candidate films',
      );
      await expect(page.locator('#runtime-min')).toHaveValue('1');
      await expect(page.locator('#runtime-min')).toBeEnabled();
      const newQueries = mock.requests
        .slice(beforeYearChange)
        .filter((request) => request.kind === 'search')
        .map((request) => request.params.query);
      expect(newQueries).toEqual(['fourth estate']);
      expect(mock.searchCalls()).toBe(2);

      const beforeSecondChange = mock.requests.length;
      await page.locator('#year-to').fill('2003');
      await expect(page.locator('#pick-button')).toBeEnabled();
      await expect(page.locator('#runtime-min')).toHaveValue('1');
      await expect(page.locator('#metadata-enrich-notice')).toHaveCount(0);
      await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
      await expect(page.locator('#filter-match-count')).toContainText(
        '1 of 5 film(s) match your filters.',
      );
      await page.locator('#pick-button').click();
      await expect(page.locator('#metadata-match-summary')).toContainText(
        'Matched 1 of 1 checked candidate films',
      );
      const secondQueries = mock.requests
        .slice(beforeSecondChange)
        .filter((request) => request.kind === 'search')
        .map((request) => request.params.query);
      expect(secondQueries).toEqual(['third coast']);
      expect(mock.searchCalls()).toBe(3);
      await page.waitForTimeout(250);
      await expect(page.locator('#metadata-match-summary')).toContainText(
        'Matched 1 of 1 checked candidate films',
      );
    } finally {
      release();
      mock.options.searchGates.delete(1);
    }
    mock.expectClean();
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
  });

  test('changing the uploaded file during in-flight candidate enrichment aborts and clears metadata without stale notices', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);
    await openFilters(page);

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mock.options.searchGates.set(1, gate);
    try {
      await page.locator('#runtime-min').fill('1');
      await page.waitForTimeout(250);
      expect(mock.searchCalls()).toBe(0);
      await page.locator('#pick-button').click();
      await expect(page.locator('#metadata-enrich-progress')).toBeVisible();
      const twoFilmCsv =
        'Date,Name,Year,Letterboxd URI\n' +
        '2024-01-01,First Light,2001,https://boxd.it/aa01\n' +
        '2024-01-02,Second Wind,2002,https://boxd.it/bb02\n';
      await page.locator('#random-watchlist-file').setInputFiles(csvPayload(twoFilmCsv));
      await expect(page.locator('.stats-summary')).toContainText('Found 2 film(s)');
      await expect(page.locator('#runtime-min')).toHaveValue('');
      await expect(page.locator('#runtime-min')).toBeEnabled();
      await expect(page.locator('#metadata-enrich-progress')).toHaveCount(0);
      await expect(page.locator('#metadata-enrich-notice')).toHaveCount(0);
      await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
      await expect(page.locator('#pick-button')).toBeEnabled();
      const searchAfterFileChange = mock.searchCalls();
      release();
      await page.waitForTimeout(350);
      expect(mock.searchCalls()).toBe(searchAfterFileChange);
      await expect(page.locator('#metadata-enrich-notice')).toHaveCount(0);
      await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
      await expect(page.locator('#runtime-min')).toHaveValue('');
    } finally {
      release();
      mock.options.searchGates.delete(1);
    }
    mock.expectClean();
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
  });

  test('rolling again during results enrichment aborts the stale lookup and renders only the newest pick metadata', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    const twoFilmCsv =
      'Date,Name,Year,Letterboxd URI\n' +
      '2024-01-01,First Light,2001,https://boxd.it/aa01\n' +
      '2024-01-02,Second Wind,2002,https://boxd.it/bb02\n';
    await page.locator('#random-watchlist-file').setInputFiles(csvPayload(twoFilmCsv));
    await expect(page.locator('.stats-summary')).toContainText('Found 2 film(s)');

    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mock.options.searchGates.set(1, gate);
    try {
      await page.locator('#pick-button').click();
      await expect(page.locator('.result-card')).toHaveCount(1);
      await expect(page.locator('#results-metadata-loading')).toBeVisible();
      const firstHeading = (await page.locator('#result-heading-0').textContent()) ?? '';
      const firstWasFirstLight = firstHeading.includes('First Light');
      const other = firstWasFirstLight
        ? {
            title: 'Second Wind',
            year: '2002',
            director: 'Second Director',
            poster: SECOND_POSTER,
          }
        : {
            title: 'First Light',
            year: '2001',
            director: FIRST_DIRECTOR,
            poster: FIRST_POSTER,
          };
      await openFilters(page);
      await page.locator('#year-from').fill(other.year);
      await page.locator('#year-to').fill(other.year);
      await expect(page.locator('#filter-match-count')).toContainText(
        '1 of 2 film(s) match your filters.',
      );
      await page.locator('#roll-again-button').click();
      await expect(page.locator('#result-heading-0')).toContainText(other.title);
      await expect(page.locator('.result-card__director')).toContainText(other.director);
      await expect(page.locator('.result-card img.film-poster__image')).toHaveAttribute(
        'src',
        other.poster,
      );
      await expect(page.locator('#results-metadata-loading')).toHaveCount(0);
      await expect(page.locator('#results-metadata-notice')).toHaveCount(0);
      await expect(page.locator('#roll-again-button')).toBeFocused();
      release();
      await page.waitForTimeout(350);
      await expect(page.locator('#result-heading-0')).toContainText(other.title);
      await expect(page.locator('.result-card__director')).toContainText(other.director);
      await expect(page.locator('.result-card img.film-poster__image')).toHaveAttribute(
        'src',
        other.poster,
      );
      await expect(page.locator('.result-card__director')).toHaveCount(1);
      expect(mock.searchCalls()).toBe(2);
      expect(mock.detailsCalls()).toBe(1);
    } finally {
      release();
      mock.options.searchGates.delete(1);
    }
    mock.expectClean();
    expect(
      thirdPartyRequests(monitor, new URL(page.url()).origin, [
        TMDB_API_ORIGIN,
        TMDB_IMAGE_ORIGIN,
      ]),
    ).toEqual([]);
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
  });
});

test.describe('Poster fallback, XSS, accessibility, and privacy for TMDB BYOK', () => {
  test.skip(
    fakeCoreMode,
    'BYOK metadata requires the real-WASM build; fake-mode CI only runs metadata.spec.ts.',
  );

  for (const behavior of ['not-found', 'abort'] as const) {
    test(`poster image ${behavior} falls back to the deterministic poster while keeping metadata and CSP intact`, async ({
      page,
    }) => {
      const mock = await createTmdbMock(page, { posterBehavior: () => behavior });
      await installCspMonitor(page);
      const monitor = monitorNetwork(page);
      await page.goto('random/');
      await expectCspMeta(page);
      await enterActiveToken(page);
      await uploadValidSmall(page);
      await page.locator('#pick-button').click();
      await expect(page.locator('.result-card')).toHaveCount(1);
      await expect(page.locator('.result-card__director')).toHaveCount(1);
      await expect(page.locator('.result-card__tagline')).toHaveCount(1);
      await expect
        .poll(() =>
          monitor.requests.some((url) => url.startsWith(`${TMDB_IMAGE_ORIGIN}/t/p/`)),
        )
        .toBe(true);
      await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
      await expect(
        page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
      ).toHaveCount(1);
      await expect(page.locator('.result-card__director')).toHaveCount(1);
      await expect(page.locator('#results-metadata-notice')).toHaveCount(0);
      if (behavior === 'not-found') {
        expect(monitor.badStatuses).toHaveLength(1);
        expect(monitor.badStatuses[0]).toMatch(/^404 https:\/\/image\.tmdb\.org\/t\/p\/w500\//);
      } else {
        expect(monitor.failed).toHaveLength(1);
        expect(monitor.failed[0]).toContain('https://image.tmdb.org/t/p/w500/');
      }
      expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN])).toEqual([]);
      await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
      await expectSettledClean(mock, page);
    });
  }

  test('malicious TMDb metadata is rendered literally with no execution, no injected elements, and no token in the DOM', async ({
    page,
  }) => {
    const maliciousTitleA = '<script>window.__xss=1</script>';
    const maliciousTitleB = '<img src=x onerror=alert(1)>';
    const films: MockTmdbFilm[] = [
      {
        key: 'boxd:xs01',
        title: maliciousTitleA,
        year: 2000,
        tmdbId: 11,
        status: 'matched',
        metadata: {
          runtime_minutes: 100,
          genres: [
            { id: 28, name: 'Action' },
            { id: 9_999, name: '<svg onload=window.__genreX=1>' },
          ],
          director: '<svg onload=alert(1)>',
          tagline: '<img src=x onerror=alert(1)>',
          overview: '<img src=y onerror=alert(2)>',
          poster_path: null,
        },
      },
      {
        key: 'boxd:xs02',
        title: maliciousTitleB,
        year: 2001,
        tmdbId: 12,
        status: 'matched',
        metadata: {
          runtime_minutes: 105,
          genres: [{ id: 28, name: 'Action' }],
          director: 'Safe Director',
          tagline: 'Safe Tagline',
          overview: 'Safe Synopsis',
          poster_path: null,
        },
      },
    ];
    const mock = await createTmdbMock(page, { films });
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    const dialogs: string[] = [];
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.dismiss();
    });
    const logs = capturePageLogs(page);
    const csv =
      'Date,Name,Year,Letterboxd URI\n' +
      '2024-01-01,"<script>window.__xss=1</script>",2000,https://boxd.it/xs01\n' +
      '2024-01-02,"<img src=x onerror=alert(1)>",2001,https://boxd.it/xs02\n';

    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await page.locator('#random-watchlist-file').setInputFiles(csvPayload(csv));
    await expect(page.locator('.stats-summary')).toContainText('Found 2 film(s)');
    await page.locator('#sample-count').fill('2');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(2);
    await expect(page.locator('.result-card__director')).toHaveCount(2);
    await expect(page.locator('.result-card__tagline')).toHaveCount(2);
    await expect(page.locator('.results').getByText(maliciousTitleA).first()).toBeVisible();
    await expect(page.locator('.results').getByText(maliciousTitleB).first()).toBeVisible();
    await expect(page.locator('.result-card__director').filter({ hasText: '<svg onload=alert(1)>' })).toBeVisible();
    await expect(page.locator('.result-card__tagline').filter({ hasText: maliciousTitleB })).toBeVisible();
    await expect(page.locator('.result-card__overview')).toHaveCount(2);
    await expect(page.locator('.result-card__overview').filter({ hasText: '<img src=y onerror=alert(2)>' })).toBeVisible();
    await expect(page.locator('.result-card__overview').filter({ hasText: 'Safe Synopsis' })).toBeVisible();
    await expect(page.locator('.results script')).toHaveCount(0);
    await expect(page.locator('.results img')).toHaveCount(0);
    await expect(page.locator('.results [onerror], .results [onload], .results svg')).toHaveCount(0);
    await expect(page.locator('.result-card .film-poster[data-poster-placeholder="true"]')).toHaveCount(2);
    const execution = await page.evaluate(() => ({
      xss: (window as unknown as Record<string, unknown>).__xss,
      genreX: (window as unknown as Record<string, unknown>).__genreX,
      bodyHasGenrePayload: document.body.innerText.includes('__genreX'),
      bodyHasAlertHandler: document.body.innerHTML.includes('<svg onload=alert(1)>'),
    }));
    expect(execution).toEqual({
      xss: undefined,
      genreX: undefined,
      bodyHasGenrePayload: false,
      bodyHasAlertHandler: false,
    });
    expect(dialogs).toEqual([]);
    expect(logs.pageErrors).toEqual([]);
    expect(monitor.requests.filter((url) => url.includes(FAKE_TMDB_TOKEN))).toEqual([]);
    expect(thirdPartyRequests(monitor, new URL(page.url()).origin, [TMDB_API_ORIGIN])).toEqual([]);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    mock.expectClean();
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
  });

  test('omits the synopsis for blank overview text while keeping other metadata', async ({
    page,
  }) => {
    const films: MockTmdbFilm[] = [
      {
        key: 'boxd:bl01',
        title: 'Blank Synopsis Film',
        year: 2000,
        tmdbId: 41,
        status: 'matched',
        metadata: {
          runtime_minutes: 100,
          genres: [{ id: 28, name: 'Action' }],
          director: 'Blank Director',
          tagline: 'Blank Tagline',
          overview: '   ',
          poster_path: null,
        },
      },
    ];
    const mock = await createTmdbMock(page, { films });
    await page.goto('random/');
    await enterActiveToken(page);
    const csv =
      'Date,Name,Year,Letterboxd URI\n' +
      '2024-01-01,Blank Synopsis Film,2000,https://boxd.it/bl01\n';
    await page.locator('#random-watchlist-file').setInputFiles(csvPayload(csv));
    await expect(page.locator('.stats-summary')).toContainText('Found 1 film(s)');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('.result-card__director')).toHaveCount(1);
    await expect(page.locator('.result-card__tagline')).toHaveCount(1);
    await expect(page.locator('.result-card__overview')).toHaveCount(0);
    mock.expectClean();
  });

  test('key panel, error, candidate, and results states are axe-clean with valid descriptions, focus management, and no overflow', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    const origin = new URL(page.url()).origin;

    await expect(page.locator('#tmdb-key-panel')).toHaveAttribute(
      'aria-labelledby',
      'tmdb-key-heading',
    );
    await expect(page.locator('label[for="tmdb-key-input"]')).toContainText(
      'TMDB API Read Access Token',
    );
    await expect(page.locator('#tmdb-key-input')).toHaveAttribute(
      'aria-describedby',
      'tmdb-key-hint tmdb-key-error',
    );
    const descriptionState = await page.evaluate(() =>
      ['tmdb-key-heading', 'tmdb-key-hint', 'tmdb-key-disclosure', 'tmdb-key-error'].map((id) => ({
        id,
        exists: document.getElementById(id) !== null,
      })),
    );
    expect(descriptionState.every((entry) => entry.exists)).toBe(true);
    await expect(page.locator('#tmdb-key-info-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#tmdb-key-disclosure')).toBeHidden();
    const infoToggleBox = await page.locator('#tmdb-key-info-toggle').boundingBox();
    const infoCircle = page.locator('#tmdb-key-info-toggle .tmdb-key-panel__info-circle');
    const infoCircleBox = await infoCircle.boundingBox();
    expect(infoToggleBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(infoCircleBox?.width ?? 0).toBeLessThanOrEqual(22.5);
    expect(await infoCircle.evaluate((element) => getComputedStyle(element).fontSize)).toBe('16px');
    expect(
      await infoCircle.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
      ),
    ).toBe(true);
    await page.locator('#tmdb-key-info-toggle').click();
    await expect(page.locator('#tmdb-key-info-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#tmdb-key-disclosure')).toBeVisible();
    await expect(page.locator('#tmdb-key-input')).toHaveAttribute(
      'aria-describedby',
      'tmdb-key-hint tmdb-key-disclosure tmdb-key-error',
    );
    await expectAxeClean(page);
    await expectNoHorizontalOverflow(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await page.locator('#tmdb-key-info-toggle').click();
    await expect(page.locator('#tmdb-key-info-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#tmdb-key-disclosure')).toBeHidden();
    await expect(page.locator('#tmdb-key-input')).toHaveAttribute(
      'aria-describedby',
      'tmdb-key-hint tmdb-key-error',
    );

    await page.locator('#tmdb-key-input').fill('x'.repeat(1_025));
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('.error-summary')).toBeFocused();
    await expect(page.locator('.error-summary a')).toHaveAttribute('href', '#tmdb-key-input');
    await expect(page.locator('#tmdb-key-error')).toBeVisible();
    await page.locator('.error-summary a').click();
    await expect(page.locator('#tmdb-key-input')).toBeFocused();
    await expectAxeClean(page);
    await expectNoErrorEcho(page);
    await expectNoHorizontalOverflow(page);

    await enterActiveToken(page);
    await uploadValidSmall(page);
    const filtersAboveKeyPanel = await page.evaluate(() => {
      const filters = document.getElementById('filters-section');
      const keyPanel = document.getElementById('tmdb-key-panel');
      return Boolean(
        filters &&
          keyPanel &&
          filters.compareDocumentPosition(keyPanel) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });
    expect(filtersAboveKeyPanel).toBe(true);
    await openFilters(page);
    const runtimeFrom = await page.locator('#runtime-min').boundingBox();
    const runtimeTo = await page.locator('#runtime-max').boundingBox();
    expect(runtimeFrom && runtimeTo).toBeTruthy();
    expect(Math.abs((runtimeFrom?.y ?? 0) - (runtimeTo?.y ?? 0))).toBeLessThanOrEqual(2);
    expect(runtimeFrom?.x ?? 0).toBeLessThan(runtimeTo?.x ?? 0);
    await page.locator('#runtime-min').fill('1');
    await page.locator('#pick-button').click();
    await expect(page.locator('#metadata-match-summary')).toContainText(
      'Matched 1 of 1 checked candidate films',
    );
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expectAxeClean(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await expectNoHorizontalOverflow(page);

    await page.locator('#sample-count').fill('2');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(2);
    await expect(page.locator('.result-card__director')).toHaveCount(2);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(2);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expectAxeClean(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.locator('.result-card')).toHaveCount(2);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expectAxeClean(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await expectNoHorizontalOverflow(page);
    expect(
      thirdPartyRequests(monitor, origin, [TMDB_API_ORIGIN, TMDB_IMAGE_ORIGIN]),
    ).toEqual([]);
    mock.expectClean();
    await expectNoCspViolations(page);
  });

  test('an unremembered token stays session-only: no token in storage, cookie, URL, DOM, status, or console, and input clears after submit', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const logs = capturePageLogs(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await expect(page.locator('#tmdb-key-input')).toHaveValue(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#tmdb-key-input')).toHaveValue('');
    await page.locator('#tmdb-key-info-toggle').click();
    await expect(page.locator('#tmdb-key-disclosure')).toBeVisible();
    await expect(page.locator('#tmdb-key-disclosure')).toContainText("stays in this page's memory");
    await expect(page.locator('#tmdb-key-disclosure')).toContainText('6 months');
    await expect(page.locator('#tmdb-key-disclosure')).toContainText('Authorization header');
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);

    await uploadValidSmall(page);
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card__director')).toHaveCount(1);
    await expect(page.locator('.result-card img.film-poster__image')).toBeVisible();
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);

    await openFilters(page);
    await page.locator('#runtime-min').fill('1');
    await page.locator('#pick-button').click();
    await expect(page.locator('#metadata-match-summary')).toContainText(
      'Matched 1 of 1 checked candidate films',
    );
    await expect(page.locator('#tmdb-key-input')).toHaveValue('');
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);

    const requestsBeforeClear = mock.requests.length;
    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('[role="status"]')).toContainText('TMDB token cleared from this page.');
    await expect(page.locator('#tmdb-key-input')).toHaveValue('');
    await expect(page.locator('.result-card__director')).toHaveCount(0);
    await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
    await expect(
      page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).toHaveCount(1);
    await page.waitForTimeout(250);
    expect(mock.requests).toHaveLength(requestsBeforeClear);
    expect(logs.consoleMessages.some((message) => message.includes(FAKE_TMDB_TOKEN))).toBe(false);
    expect(logs.pageErrors).toEqual([]);
    await expect(page.locator('#tmdb-key-disclosure')).not.toContainText(FAKE_TMDB_TOKEN);
    await expectNoTokenPersistence(page, FAKE_TMDB_TOKEN);
    await expectSettledClean(mock, page);
  });

  test('Clear key with a loaded watchlist keeps the clear confirmation in the status region', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await enterActiveToken(page);
    await uploadValidSmall(page);
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card__director')).toHaveCount(1);

    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('#tmdb-key-clear')).toHaveCount(0);
    const status = page.locator('[role="status"]');
    await expect(status).toContainText('TMDB token cleared from this page.');
    await page.waitForTimeout(350);
    await expect(status).toContainText('TMDB token cleared from this page.');
    await expect(status).not.toContainText('match your filters');
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
    await expectSettledClean(mock, page);
  });
});

test.describe('BYOK remembered token and request counter (mocked TMDb)', () => {
  test.skip(
    fakeCoreMode,
    'BYOK metadata requires the real-WASM build; fake-mode CI runs metadata.spec.ts.',
  );

  test('remembers a validated token across reloads with its request count, and forgets it on uncheck or Clear key', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    const logs = capturePageLogs(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await page.locator('#tmdb-key-remember').check();
    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#tmdb-key-request-count')).toContainText(
      'TMDB requests made with this token: 1.',
    );
    await expect(page.locator('#tmdb-key-remember')).toBeChecked();
    await expect(page.locator('#tmdb-key-remember-hint')).toContainText('Saved in this browser until');
    const stored = await page.evaluate(() =>
      localStorage.getItem('project-shovel.tmdb-session.v1'),
    );
    expect(stored).toContain(FAKE_TMDB_TOKEN);
    expect(
      await page.evaluate(() => document.documentElement.outerHTML.includes('test-read-access-token')),
    ).toBe(false);

    await page.reload();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#tmdb-key-request-count')).toContainText(
      'TMDB requests made with this token: 2.',
    );
    await expect(page.locator('#tmdb-key-remember')).toBeChecked();
    await expect(page.locator('#tmdb-key-input')).toHaveValue('');
    expect(mock.requests.filter((request) => request.kind === 'configuration')).toHaveLength(2);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);

    await page.locator('#tmdb-key-remember').uncheck();
    await expect
      .poll(async () =>
        page.evaluate(() => localStorage.getItem('project-shovel.tmdb-session.v1')),
      )
      .toBeNull();
    await expect(page.locator('[role="status"]')).toContainText(
      'Saved TMDB token removed from this device.',
    );
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#tmdb-key-remember')).toBeDisabled();

    await page.locator('#tmdb-key-clear').click();
    await expect(page.locator('#tmdb-key-request-count')).toHaveCount(0);
    expect(logs.pageErrors).toEqual([]);
    expect(logs.consoleMessages.some((message) => message.includes(FAKE_TMDB_TOKEN))).toBe(false);
    await expectSettledClean(mock, page);
  });

  test('deletes an expired saved token on load without requests', async ({ page }) => {
    const mock = await createTmdbMock(page);
    await page.goto('random/');
    const past = Date.now() - 7 * 31 * 24 * 60 * 60 * 1000;
    await page.evaluate(
      ({ token, savedAt }) => {
        localStorage.setItem(
          'project-shovel.tmdb-session.v1',
          JSON.stringify({ v: 1, token, savedAt, requestCount: 10 }),
        );
      },
      { token: FAKE_TMDB_TOKEN, savedAt: past },
    );
    await page.reload();
    await expect
      .poll(async () =>
        page.evaluate(() => localStorage.getItem('project-shovel.tmdb-session.v1')),
      )
      .toBeNull();
    await expect(page.locator('#tmdb-key-status')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-request-count')).toHaveCount(0);
    expect(mock.requests).toHaveLength(0);
  });

  test('shows the live request count and reflects actual 429 rate-limit headers', async ({
    page,
  }) => {
    const mock = await createTmdbMock(page);
    await installCspMonitor(page);
    mock.options.configurationStatus = 429;
    mock.options.configurationHeaders = {
      'retry-after': '7',
      'x-ratelimit-limit': '40',
      'x-ratelimit-remaining': '0',
    };
    await page.goto('random/');
    await page.locator('#tmdb-key-input').fill(FAKE_TMDB_TOKEN);
    await page.locator('#tmdb-key-submit').click();
    await expect(page.locator('#tmdb-key-notice')).toContainText('Try again in 7 second(s).');
    await expect(page.locator('#tmdb-key-request-warning')).toContainText('HTTP 429');
    await expect(page.locator('#tmdb-key-request-warning')).toContainText('Retry-After: 7 second(s)');
    await expect(page.locator('#tmdb-key-request-warning')).toContainText(
      '0 of 40 requests remaining',
    );
    await expect(page.locator('#tmdb-key-request-count')).toContainText('1');
    await expectSingleStatusRegion(page);
    mock.options.configurationStatus = 200;
    mock.options.configurationHeaders = {};
    await page.locator('#tmdb-key-retry').click();
    await expect(page.locator('#tmdb-key-status')).toContainText(
      'TMDB token is active for this page session.',
    );
    await expect(page.locator('#tmdb-key-request-warning')).toHaveCount(0);
    await expect(page.locator('#tmdb-key-request-count')).toContainText('2');
    await expectSettledClean(mock, page);
  });
});
