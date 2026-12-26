import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import RandomPage from '../../src/routes/random/RandomPage.svelte';
import {
  CoreError,
  FakeCoreClient,
  type CoreClient,
  type FakeCoreClientOptions,
  type FakeMetadataEntry,
  type FilmMetadata,
  type Filters,
  type MetadataEnrichRequest,
  type MetadataMap,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type WatchlistFileInput,
} from '../../src/lib/core';
import { byId, fixtureFile, selectFiles, setInputValue } from './helpers';

const FALLBACK_POSTER = 'https://image.tmdb.org/t/p/w500/first.jpg';
const FALLBACK_THUMB = 'https://image.tmdb.org/t/p/w342/first.jpg';

function makeMetadata(overrides: Partial<FilmMetadata> = {}): FilmMetadata {
  return {
    tmdb_id: 101,
    runtime_minutes: 100,
    genres: [{ id: 28, name: 'Action' }],
    director: 'Jane Director',
    tagline: 'A memorable tagline.',
    poster_url: FALLBACK_POSTER,
    poster_thumb_url: FALLBACK_THUMB,
    ...overrides,
  };
}

function allMovieMetadata(): Record<string, FakeMetadataEntry> {
  return {
    'First Light': {
      metadata: makeMetadata({ tmdb_id: 1, runtime_minutes: 100, genres: [{ id: 28, name: 'Action' }] }),
    },
    'Second Wind': {
      metadata: makeMetadata({
        tmdb_id: 2,
        runtime_minutes: 130,
        genres: [{ id: 18, name: 'Drama' }],
        poster_url: 'https://image.tmdb.org/t/p/w500/second.jpg',
        poster_thumb_url: 'https://image.tmdb.org/t/p/w342/second.jpg',
      }),
    },
    'Third Coast': {
      metadata: makeMetadata({ tmdb_id: 3, runtime_minutes: 90, genres: [{ id: 28, name: 'Action' }] }),
    },
    'Fourth Estate': {
      metadata: makeMetadata({ tmdb_id: 4, runtime_minutes: 110, genres: [{ id: 35, name: 'Comedy' }] }),
    },
    'Fifth Element': {
      metadata: makeMetadata({ tmdb_id: 5, runtime_minutes: 126, genres: [{ id: 878, name: 'Science Fiction' }] }),
    },
  };
}

function enabledClient(
  config: NonNullable<FakeCoreClientOptions['metadata']> = {},
): FakeCoreClient {
  return new FakeCoreClient({
    metadata: {
      enabled: true,
      batch_size: 25,
      films: allMovieMetadata(),
      ...config,
    },
  });
}

function cloneRequest(request: MetadataEnrichRequest): MetadataEnrichRequest {
  return {
    ...request,
    keys: request.keys ? [...request.keys] : undefined,
    filters: request.filters ? { ...request.filters } : undefined,
  };
}

class RecordingMetadataClient extends FakeCoreClient {
  enrichCalls: MetadataEnrichRequest[] = [];
  completedEnrichCalls = 0;
  countCalls: Array<{ filters?: Filters; metadata?: MetadataMap }> = [];
  pickCalls: Array<{ options: RandomRequestOptions; metadata?: MetadataMap }> = [];

  constructor(options?: FakeCoreClientOptions) {
    super(options);
  }

  override async enrichMetadata(
    input: WatchlistFileInput,
    request: MetadataEnrichRequest,
    signal?: AbortSignal,
  ) {
    this.enrichCalls.push(cloneRequest(request));
    try {
      return await super.enrichMetadata(input, request, signal);
    } finally {
      this.completedEnrichCalls += 1;
    }
  }

  override async countEligible(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
    metadata?: MetadataMap,
  ): Promise<number> {
    this.countCalls.push({
      filters: filters ? { ...filters } : undefined,
      metadata: metadata ? { ...metadata } : undefined,
    });
    return super.countEligible(input, filters, signal, metadata);
  }

  override async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
    metadata?: MetadataMap,
  ): Promise<RandomPickerOutput> {
    this.pickCalls.push({
      options: {
        ...options,
        filters: options.filters ? { ...options.filters } : undefined,
      },
      metadata: metadata ? { ...metadata } : undefined,
    });
    return super.pickRandom(input, options, signal, metadata);
  }
}

function renderPage(client: CoreClient) {
  const result = render(RandomPage, { props: { client } });
  const input = () => byId<HTMLInputElement>(result.container, 'random-watchlist-file');
  const pickButton = () => byId<HTMLButtonElement>(result.container, 'pick-button');
  return { ...result, input, pickButton };
}

async function loadSmall(input: HTMLInputElement, container: HTMLElement) {
  await selectFiles(input, [fixtureFile('valid_small.csv', 'watchlist.csv')]);
  await waitFor(() => {
    expect(container.textContent).toContain('Found 5 film(s)');
  });
}

function openFilters(container: HTMLElement) {
  const summary = container.querySelector('#filters-section summary');
  expect(summary).not.toBeNull();
  return fireEvent.click(summary!);
}

async function enableFilterConsent(container: HTMLElement) {
  const checkbox = await waitFor(() => {
    const element = container.querySelector<HTMLInputElement>('#metadata-filter-opt-in');
    expect(element).not.toBeNull();
    return element!;
  });
  await fireEvent.click(checkbox);
}

async function enableResultsConsent(container: HTMLElement) {
  const checkbox = await waitFor(() => {
    const element = container.querySelector<HTMLInputElement>('#metadata-results-opt-in');
    expect(element).not.toBeNull();
    return element!;
  });
  await fireEvent.click(checkbox);
}

describe('RandomPage metadata opt-in UX', () => {
  it('keeps default fake mode metadata-free with no controls and fallback posters', async () => {
    const { input, pickButton, container } = renderPage(new FakeCoreClient());
    await loadSmall(input(), container);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.querySelector('#metadata-results-opt-in')).toBeNull();
    expect(container.querySelector('#metadata-filter-opt-in')).toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();
    expect(container.querySelector('#genres-trigger')).toBeNull();
    expect(container.querySelector('#metadata-unavailable-notice')).toBeNull();
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.result-card .film-poster[data-poster-placeholder="true"]')).not.toBeNull();
  });

  it('shows a muted notice instead of metadata controls when HTTP metadata is disabled', async () => {
    const remoteClient = new Proxy(new FakeCoreClient(), {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const { input, pickButton, container } = renderPage(remoteClient);
    await loadSmall(input(), container);
    const notice = await waitFor(() => {
      const element = container.querySelector('#metadata-unavailable-notice');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(notice.textContent).toContain('metadata service');
    expect(container.querySelector('#metadata-results-opt-in')).toBeNull();
    expect(container.querySelector('#metadata-filter-opt-in')).toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();
    expect(container.querySelector('#genres-trigger')).toBeNull();
    expect(pickButton().disabled).toBe(false);
  });

  it('renders two independent unchecked opt-ins with accurate disclosures and disabled controls', async () => {
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    const resultsOptIn = await waitFor(() => {
      const element = container.querySelector<HTMLInputElement>('#metadata-results-opt-in');
      expect(element).not.toBeNull();
      return element!;
    });
    const filterOptIn = byId<HTMLInputElement>(container, 'metadata-filter-opt-in');
    expect(resultsOptIn.checked).toBe(false);
    expect(filterOptIn.checked).toBe(false);
    expect(container.querySelector('#metadata-results-disclosure')?.textContent).toContain(
      'through this site\'s API to TMDB',
    );
    expect(container.querySelector('#metadata-results-disclosure')?.textContent).toContain(
      'Poster images load from the TMDB CDN',
    );
    expect(container.querySelector('#metadata-filter-disclosure')?.textContent).toContain(
      'Nothing is stored or logged',
    );
    expect(container.querySelector('#metadata-filter-disclosure')?.textContent).toContain('250');
    const runtimeMin = byId<HTMLInputElement>(container, 'runtime-min');
    const genresTrigger = byId<HTMLButtonElement>(container, 'genres-trigger');
    expect(runtimeMin.matches(':disabled')).toBe(true);
    expect(genresTrigger.disabled).toBe(true);
    expect(container.querySelector('#metadata-filter-unavailable')?.textContent).toContain(
      'Turn on metadata enrichment',
    );

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.result-card__director')).toBeNull();
    expect(container.querySelector('.result-card__tagline')).toBeNull();
    expect(client.enrichCalls).toHaveLength(0);
  });

  it('enriches picked results after opt-in, renders poster and director/tagline, and keeps focus', async () => {
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await enableResultsConsent(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    await waitFor(() => {
      expect(client.completedEnrichCalls).toBe(1);
      expect(container.querySelector('.result-card .film-poster__image')).not.toBeNull();
    });
    expect(client.enrichCalls[0].keys?.length).toBe(1);
    expect(client.enrichCalls[0].keys?.[0]).toMatch(/^boxd:/);
    const img = container.querySelector<HTMLImageElement>('.result-card .film-poster__image');
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('decoding')).toBe('async');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img?.getAttribute('loading')).toBe('eager');
    expect(img?.getAttribute('src')).toMatch(/^https:\/\/image\.tmdb\.org\/t\/p\/w500\//);
    expect(container.querySelector('.result-card__director')?.textContent).toContain('Directed by Jane Director');
    expect(container.querySelector('.result-card__tagline')?.textContent).toContain('Tagline:');
    expect(container.querySelector('.result-card__tagline')?.textContent).toContain('A memorable tagline.');
    expect(container.querySelector('.results script')).toBeNull();
    expect(container.querySelector('.result-card a')?.getAttribute('href')).toMatch(/boxd\.it/);
    expect(document.activeElement).toBe(container.querySelector('#result-heading-0'));
    expect(screen.getByRole('status').textContent).toContain('Picked 1 film(s)');
  });

  it('omits blank director and tagline and falls back when poster is absent', async () => {
    const films = Object.fromEntries(
      Object.entries(allMovieMetadata()).map(([title, entry]) => [
        title,
        {
          metadata: {
            ...entry.metadata!,
            director: '   ',
            tagline: '  ',
            poster_url: null,
            poster_thumb_url: null,
          },
        },
      ]),
    );
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await enableResultsConsent(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    await waitFor(() => {
      expect(client.completedEnrichCalls).toBe(1);
    });
    await waitFor(() => {
      expect(container.querySelector('#results-metadata-loading')).toBeNull();
    });
    expect(container.querySelector('.result-card__director')).toBeNull();
    expect(container.querySelector('.result-card__tagline')).toBeNull();
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.result-card .film-poster[data-poster-placeholder="true"]')).not.toBeNull();
  });

  it('enriches an already-picked result when results consent is enabled later', async () => {
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(client.enrichCalls).toHaveLength(0);
    await enableResultsConsent(container);
    await waitFor(() => {
      expect(client.completedEnrichCalls).toBe(1);
      expect(container.querySelector('.result-card__director')).not.toBeNull();
    });
    expect(container.querySelector('.results img')).not.toBeNull();
  });

  it('shows one non-blocking results error notice with Retry and preserves pick focus', async () => {
    class FlakyResultsClient extends RecordingMetadataClient {
      private failed = false;

      override async enrichMetadata(
        input: WatchlistFileInput,
        request: MetadataEnrichRequest,
        signal?: AbortSignal,
      ) {
        this.enrichCalls.push(cloneRequest(request));
        if (!this.failed) {
          this.failed = true;
          throw new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.');
        }
        try {
          return await FakeCoreClient.prototype.enrichMetadata!.call(this, input, request, signal);
        } finally {
          this.completedEnrichCalls += 1;
        }
      }
    }
    const client = new FlakyResultsClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await enableResultsConsent(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#results-metadata-notice')).not.toBeNull();
    });
    const notice = container.querySelector('#results-metadata-notice')!;
    expect(notice.textContent).toContain('Retry');
    expect(container.querySelector('#results-metadata-notice')?.getAttribute('role')).toBeNull();
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(screen.getByRole('status').textContent).not.toContain('could not be reached');
    expect(document.activeElement).toBe(container.querySelector('#result-heading-0'));
    expect(container.querySelector('.results img')).toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'results-metadata-retry'));
    await waitFor(() => {
      expect(container.querySelector('#results-metadata-notice')).toBeNull();
      expect(container.querySelector('.result-card__director')).not.toBeNull();
      expect(container.querySelector('.results img')).not.toBeNull();
    });
  });

  it('progressively enriches candidates, accumulates match summary, and filters with runtime/genres', async () => {
    const films = allMovieMetadata();
    films['Fourth Estate'] = { status: 'year_mismatch' };
    films['Fifth Element'] = { status: 'unmatched' };
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 2, films },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    expect(client.enrichCalls.map((call) => call.offset)).toEqual([0, 2, 4]);
    expect(client.enrichCalls.every((call) => call.limit === 2)).toBe(true);
    const summary = container.querySelector('#metadata-match-summary')!;
    expect(summary.textContent).toMatch(/Matched 3 of 5 candidate films/);
    expect(summary.textContent).toMatch(/year mismatch\s+1/);
    expect(summary.textContent).toMatch(/unmatched\s+1/);
    expect(summary.textContent).toMatch(/errors\s+0/);
    expect(summary.getAttribute('role')).toBeNull();
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelector('#metadata-match-hint')?.textContent).toMatch(
      /excluded only while that constraint is\s+active/,
    );

    const genresTrigger = byId<HTMLButtonElement>(container, 'genres-trigger');
    expect(genresTrigger.disabled).toBe(false);
    expect(genresTrigger.textContent).toContain('All genres');
    await fireEvent.click(genresTrigger);
    expect(genresTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(genresTrigger.getAttribute('aria-controls')).toBe('genres-panel');
    const panel = byId<HTMLDivElement>(container, 'genres-panel');
    expect(panel.hidden).toBe(false);
    const labels = Array.from(panel.querySelectorAll('label span')).map((span) => span.textContent);
    expect(labels).toHaveLength(19);
    expect(labels[0]).toBe('Action');
    expect(labels[labels.length - 1]).toBe('Western');
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-28'));
    expect(genresTrigger.textContent).toContain('1 genre selected');
    await fireEvent.keyDown(panel.querySelector('#genre-28')!, { key: 'Escape' });
    expect(genresTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(genresTrigger);
    await fireEvent.click(genresTrigger);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'clear-genres-button'));
    expect(genresTrigger.textContent).toContain('All genres');

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '120');
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-28'));
    await waitFor(() => {
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('1 of 5');
    });
    const lastCount = client.countCalls[client.countCalls.length - 1];
    expect(lastCount.filters).toEqual({ runtime_from: 95, runtime_to: 120, genres: [28] });
    expect(Object.keys(lastCount.metadata ?? {})).toEqual(['boxd:aa01', 'boxd:bb02', 'boxd:cc03']);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    const lastPick = client.pickCalls[client.pickCalls.length - 1];
    expect(lastPick.options.filters).toEqual({ runtime_from: 95, runtime_to: 120, genres: [28] });
    expect(Object.keys(lastPick.metadata ?? {})).toEqual(['boxd:aa01', 'boxd:bb02', 'boxd:cc03']);
    expect(container.querySelector('#result-heading-0')?.textContent).toContain('First Light');
    expect(container.querySelector('.result-card__director')?.textContent).toContain('Jane Director');
    expect(container.querySelector('.results img')).not.toBeNull();
  });

  it('validates runtime fields, treats cleared number inputs as blank, and shows error anchors', async () => {
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '130');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '100');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'The runtime "from" value must not be greater than the "to" value.',
      );
    });
    expect(container.querySelector('.error-summary a')?.getAttribute('href')).toBe('#runtime-min');
    expect(byId<HTMLInputElement>(container, 'runtime-min').getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('#runtime-min-error')?.textContent).toContain('runtime');

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '0');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'between 1 and 1440',
      );
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.error-summary')).toBeNull();
  });

  it('cancels progressive enrichment, shows retry, and resumes from the next offset', async () => {
    class CancelOnceClient extends RecordingMetadataClient {
      private blocked = false;

      override async enrichMetadata(
        input: WatchlistFileInput,
        request: MetadataEnrichRequest,
        signal?: AbortSignal,
      ) {
        this.enrichCalls.push(cloneRequest(request));
        if (!this.blocked && this.enrichCalls.length === 2) {
          this.blocked = true;
          return new Promise<never>((_resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => reject(new CoreError('CANCELLED', 'The operation was cancelled.')),
              { once: true },
            );
          });
        }
        try {
          return await FakeCoreClient.prototype.enrichMetadata!.call(this, input, request, signal);
        } finally {
          this.completedEnrichCalls += 1;
        }
      }
    }
    const client = new CancelOnceClient({
      metadata: { enabled: true, batch_size: 2, films: allMovieMetadata() },
    });
    const { input, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-progress')?.textContent).toContain('2 of 5');
    });
    expect(byId<HTMLButtonElement>(container, 'metadata-enrich-cancel')).toBeTruthy();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-cancel'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'cancelled',
      );
    });
    expect(container.querySelector('#metadata-enrich-retry')).not.toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(container.querySelector('.error-summary')).toBeNull();

    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    expect(client.enrichCalls.map((call) => call.offset)).toEqual([0, 2, 2, 4]);
    expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
      /Matched 5 of 5 candidate films/,
    );
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
  });

  it('shows 422 limit guidance and re-enriches after narrowing CSV filters', async () => {
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, max_films: 2, films: allMovieMetadata() },
    });
    const { input, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    const notice = await waitFor(() => {
      const element = container.querySelector('#metadata-enrich-notice');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(notice.textContent).toContain('limited to 2 candidate films');
    expect(notice.textContent).toContain('Narrow your filters');
    expect(notice.textContent).toContain('5 match your filters');
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 2 of 2 candidate films/,
      );
    });
    expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
    expect(client.enrichCalls[client.enrichCalls.length - 1].filters).toEqual({
      year_from: 2003,
      year_to: 2004,
    });
  });

  it('invalidates and re-enriches on CSV filter changes and clears selections on failures', async () => {
    class FailAfterFirstClient extends RecordingMetadataClient {
      private calls = 0;

      override async enrichMetadata(
        input: WatchlistFileInput,
        request: MetadataEnrichRequest,
        signal?: AbortSignal,
      ) {
        this.enrichCalls.push(cloneRequest(request));
        this.calls += 1;
        if (this.calls > 1) {
          throw new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.');
        }
        try {
          return await FakeCoreClient.prototype.enrichMetadata!.call(this, input, request, signal);
        } finally {
          this.completedEnrichCalls += 1;
        }
      }
    }
    const client = new FailAfterFirstClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '120');
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-28'));
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
    expect(byId<HTMLInputElement>(container, 'genre-28').checked).toBe(true);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2000');
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'could not be reached',
      );
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'runtime-max').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'genre-28').checked).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(container.querySelector('#genres-trigger')).toBeTruthy();
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(true);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(container.querySelector('#metadata-enrich-retry')).not.toBeNull();
  });

  it('treats per-item errors as partial, clears filters, and retries from the failed batch', async () => {
    const films = allMovieMetadata();
    films['Fifth Element'] = { status: 'error' };
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 2, films },
    });
    const { input, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'Some film details could not be loaded',
      );
    });
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(true);
    expect(container.querySelector('.error-summary')).toBeNull();
    // Retry re-fetches the affected batch and replaces its summary counts.
    films['Fifth Element'] = { metadata: makeMetadata({ tmdb_id: 5 }) };
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 5 of 5 candidate films/,
      );
    });
    expect(client.enrichCalls.map((call) => call.offset)).toEqual([0, 2, 4, 4]);
  });

  it('keeps metadata on Clear filters when CSV filters are unchanged and supports zero-match recovery', async () => {
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '500');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '600');
    await waitFor(() => {
      expect(container.querySelector('#zero-filter-state')).not.toBeNull();
    });
    expect(container.querySelector('#filter-match-count')?.textContent).toContain('0 of 5');
    const callsBefore = client.enrichCalls.length;
    await fireEvent.click(byId<HTMLButtonElement>(container, 'clear-filters-button'));
    await waitFor(() => {
      expect(container.querySelector('#zero-filter-state')).toBeNull();
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('5 of 5');
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(false);
    expect(client.enrichCalls.length).toBe(callsBefore);
  });

  it('clears metadata, summary, and both consents when the file changes', async () => {
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films: allMovieMetadata() },
    });
    const { input, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await enableFilterConsent(container);
    await enableResultsConsent(container);
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    await selectFiles(input(), [fixtureFile('missing_year.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    expect(byId<HTMLInputElement>(container, 'metadata-filter-opt-in').checked).toBe(false);
    expect(byId<HTMLInputElement>(container, 'metadata-results-opt-in').checked).toBe(false);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
  });

  it('renders malicious metadata text literally without injecting markup', async () => {
    const films = Object.fromEntries(
      Object.entries(allMovieMetadata()).map(([title, entry]) => [
        title,
        {
          metadata: {
            ...entry.metadata!,
            director: '<script>window.__metadataXss=1</script>',
            tagline: '<img src=x onerror=alert(1)>',
            poster_url: null,
            poster_thumb_url: null,
          },
        },
      ]),
    );
    const client = new RecordingMetadataClient({
      metadata: { enabled: true, batch_size: 25, films },
    });
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await enableResultsConsent(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    await waitFor(() => {
      expect(client.completedEnrichCalls).toBe(1);
      expect(container.querySelector('.result-card__director')).not.toBeNull();
    });
    expect(container.querySelector('.result-card__director')?.textContent).toContain(
      '<script>window.__metadataXss=1</script>',
    );
    expect(container.querySelector('.result-card__tagline')?.textContent).toContain(
      '<img src=x onerror=alert(1)>',
    );
    expect(container.querySelector('.results script')).toBeNull();
    expect(container.querySelector('.results img')).toBeNull();
    expect((window as unknown as { __metadataXss?: unknown }).__metadataXss).toBeUndefined();
  });
});
