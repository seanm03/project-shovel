import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import RandomPage from '../../src/routes/random/RandomPage.svelte';
import {
  CoreError,
  FakeCoreClient,
  type Filters,
  type ParsedWatchlistSummary,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type WatchlistFileInput,
} from '../../src/lib/core';
import { byId, fixtureFile, selectFiles, setInputValue, textFile } from './helpers';

function renderPage(client = new FakeCoreClient()) {
  const result = render(RandomPage, { props: { client } });
  const input = () => byId<HTMLInputElement>(result.container, 'random-watchlist-file');
  const pickButton = () => byId<HTMLButtonElement>(result.container, 'pick-button');
  const rollAgainButton = () => byId<HTMLButtonElement>(result.container, 'roll-again-button');
  const sampleInput = () => byId<HTMLInputElement>(result.container, 'sample-count');
  return { ...result, input, pickButton, rollAgainButton, sampleInput };
}

describe('RandomPage', () => {
  it('shows validation stats for a valid watchlist', async () => {
    const { input, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    expect(container.textContent).toContain('(1997–2004)');
    expect(screen.getByRole('status').textContent).toContain('Loaded watchlist');
  });

  it('shows an error for a wrong-file upload', async () => {
    const { input, container } = renderPage();
    await selectFiles(input(), [fixtureFile('watched.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('This file is watched.csv, not watchlist.csv.');
    });
    expect(container.querySelector('#pick-button')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.error-summary'));
  });

  it('rejects non-CSV and oversized files before reading', async () => {
    const { input, container } = renderPage();
    await selectFiles(input(), [textFile('notes.txt', 'hello')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Choose a .csv file exported from Letterboxd.');
    });
    const large = new Uint8Array(2 * 1024 * 1024 + 1);
    large.set(new TextEncoder().encode('Date,Name,Year,Letterboxd URI\n'));
    await selectFiles(input(), [textFile('huge.csv', '')].map(() => {
      const file = new File([large.slice().buffer], 'huge.csv', { type: 'text/csv' });
      Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(large.slice().buffer) });
      return file;
    }));
    await waitFor(() => {
      expect(container.textContent).toContain('The file exceeds the 2 MiB limit.');
    });
  });

  it('gates renamed files behind the inline confirmation checkbox and resets it on change', async () => {
    const { input, pickButton, container } = renderPage();
    await selectFiles(input(), [fixtureFile('my-watchlist.csv')]);
    const confirm = await waitFor(() => byId<HTMLInputElement>(container, 'random-watchlist-file-confirm'));
    expect(container.textContent).toContain('This file is named my-watchlist.csv, not watchlist.csv.');
    expect(pickButton().disabled).toBe(true);

    await fireEvent.click(confirm);
    await waitFor(() => {
      expect(pickButton().disabled).toBe(false);
    });

    await selectFiles(input(), [fixtureFile('export.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('This file is named export.csv, not watchlist.csv.');
    });
    expect(byId<HTMLInputElement>(container, 'random-watchlist-file-confirm').checked).toBe(false);
    expect(pickButton().disabled).toBe(true);
  });

  it('picks a film and moves focus to the first result heading', async () => {
    const { input, pickButton, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    const heading = container.querySelector<HTMLElement>('#result-heading-0');
    expect(heading?.textContent).toMatch(/\((1997|2001|2002|2003|2004)\)/);
    expect(document.activeElement).toBe(heading);
    expect(container.querySelector('.result-card a')?.getAttribute('target')).toBe('_blank');
    expect(container.querySelector('.result-card a')?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('rolls again with a fresh draw while keeping focus on the button', async () => {
    class SequencedClient extends FakeCoreClient {
      calls = 0;

      override async pickRandom(
        input: WatchlistFileInput,
        options: RandomRequestOptions,
      ): Promise<RandomPickerOutput> {
        const real = await super.pickRandom(input, { ...options, seed: '1' });
        this.calls += 1;
        return {
          ...real,
          seed: String(this.calls),
          results: [
            {
              title: this.calls === 1 ? 'First Pick' : 'Second Pick',
              year: 2001,
              letterboxd_uri: 'https://boxd.it/aa01',
            },
          ],
        };
      }
    }
    const client = new SequencedClient();
    const { input, pickButton, rollAgainButton, container } = renderPage(client);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.textContent).toContain('First Pick (2001)');
    });
    rollAgainButton().focus();
    await fireEvent.click(rollAgainButton());
    await waitFor(() => {
      expect(container.textContent).toContain('Second Pick (2001)');
    });
    expect(client.calls).toBe(2);
    expect(document.activeElement).toBe(rollAgainButton());
    expect(screen.getByRole('status').textContent).toContain('Rolled again');
  });

  it('shows Picking…, disables the primary button, and guards re-entry while a pick is in flight', async () => {
    class DeferredClient extends FakeCoreClient {
      calls = 0;
      release: (() => void) | null = null;

      override async pickRandom(
        input: WatchlistFileInput,
        options: RandomRequestOptions,
      ): Promise<RandomPickerOutput> {
        this.calls += 1;
        const real = await super.pickRandom(input, { ...options, seed: '1' });
        await new Promise<void>((resolve) => {
          this.release = resolve;
        });
        return {
          ...real,
          results: [{ title: 'Pending Pick', year: 2001, letterboxd_uri: 'https://boxd.it/aa01' }],
        };
      }
    }
    const client = new DeferredClient();
    const { input, pickButton, container } = renderPage(client);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(client.calls).toBe(1);
    });
    expect(pickButton().textContent).toBe('Picking…');
    expect(pickButton().disabled).toBe(true);
    await fireEvent.click(pickButton());
    expect(client.calls).toBe(1);
    expect(container.querySelector('.result-card')).toBeNull();

    client.release?.();
    await waitFor(() => {
      expect(container.textContent).toContain('Pending Pick (2001)');
    });
    expect(screen.getByRole('status').textContent).toContain('Picked 1 film(s)');
  });

  it('keeps roll-again enabled and focused while pending and guards re-entry', async () => {
    class DeferredRerollClient extends FakeCoreClient {
      calls = 0;
      release: (() => void) | null = null;

      override async pickRandom(
        input: WatchlistFileInput,
        options: RandomRequestOptions,
      ): Promise<RandomPickerOutput> {
        this.calls += 1;
        const real = await super.pickRandom(input, { ...options, seed: '1' });
        if (this.calls === 1) {
          return {
            ...real,
            results: [{ title: 'First Pick', year: 2001, letterboxd_uri: 'https://boxd.it/aa01' }],
          };
        }
        await new Promise<void>((resolve) => {
          this.release = resolve;
        });
        return {
          ...real,
          results: [{ title: 'Second Pick', year: 2002, letterboxd_uri: 'https://boxd.it/bb02' }],
        };
      }
    }
    const client = new DeferredRerollClient();
    const { input, pickButton, rollAgainButton, container } = renderPage(client);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.textContent).toContain('First Pick (2001)');
    });
    const rollAgain = rollAgainButton();
    rollAgain.focus();
    await fireEvent.click(rollAgain);
    await waitFor(() => {
      expect(client.calls).toBe(2);
    });
    expect(rollAgain.disabled).toBe(false);
    expect(document.activeElement).toBe(rollAgain);
    await fireEvent.click(rollAgain);
    expect(client.calls).toBe(2);

    client.release?.();
    await waitFor(() => {
      expect(container.textContent).toContain('Second Pick (2002)');
    });
    expect(screen.getByRole('status').textContent).toContain('Rolled again. Picked 1 film(s)');
    expect(document.activeElement).toBe(rollAgainButton());
  });

  it('uses non-local privacy copy when the client does not run locally', () => {
    const remoteClient = new Proxy(new FakeCoreClient(), {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const { container } = renderPage(remoteClient);
    expect(container.textContent).toContain('configured application service');
    expect(container.textContent).not.toContain('nothing is uploaded or stored');
  });

  it('exports displayed picks as a fixed-name CSV and announces the export', async () => {
    const blobs: Blob[] = [];
    const revoked: string[] = [];
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return 'blob:random-export';
      },
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: (url: string) => revoked.push(url),
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      const { input, pickButton, container } = renderPage();
      await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
      await waitFor(() => {
        expect(container.textContent).toContain('Found 5 film(s)');
      });
      expect(container.querySelector('#export-random-csv')).toBeNull();

      await fireEvent.click(pickButton());
      await waitFor(() => {
        expect(container.querySelector('.result-card')).not.toBeNull();
      });
      const exportButton = byId<HTMLButtonElement>(container, 'export-random-csv');
      expect(exportButton.getAttribute('aria-describedby')).toBe('export-random-hint');
      exportButton.focus();
      await fireEvent.click(exportButton);
      expect(screen.getByRole('status').textContent).toBe(
        'Exported 1 film(s) to project-shovel-random-picks.csv.',
      );
      expect(blobs).toHaveLength(1);
      expect(blobs[0].type).toBe('text/csv;charset=utf-8');
      const csv = await blobs[0].text();
      const [header, row] = csv.split('\r\n');
      expect(header).toBe('Title,Year,Letterboxd URI');
      const pickedTitle = container.querySelector('#result-heading-0 [dir="auto"]')?.textContent ?? '';
      expect(row).toContain(`"${pickedTitle}"`);
      expect(document.activeElement).toBe(exportButton);

      await fireEvent.click(byId<HTMLButtonElement>(container, 'roll-again-button'));
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toContain('Rolled again');
      });
      await fireEvent.click(byId<HTMLButtonElement>(container, 'export-random-csv'));
      expect(blobs).toHaveLength(2);
      await waitFor(() => {
        expect(revoked).toContain('blob:random-export');
      });

      await fireEvent.click(byId<HTMLButtonElement>(container, 'remove-file-button'));
      await waitFor(() => {
        expect(container.querySelector('#export-random-csv')).toBeNull();
      });
    } finally {
      clickSpy.mockRestore();
      if (createDescriptor) {
        Object.defineProperty(URL, 'createObjectURL', createDescriptor);
      } else {
        delete (URL as unknown as Record<string, unknown>).createObjectURL;
      }
      if (revokeDescriptor) {
        Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
      } else {
        delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
      }
    }
  });

  it('validates filters and sample count in the error summary with focus', async () => {
    const { input, pickButton, sampleInput, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2004');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2000');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.textContent).toContain('The "from" year must not be after the "to" year.');
    });
    const summary = container.querySelector('.error-summary');
    expect(summary).not.toBeNull();
    expect(document.activeElement).toBe(summary);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '');
    await setInputValue(sampleInput(), '11');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.textContent).toContain('Choose a sample count between 1 and 10.');
    });
    await setInputValue(sampleInput(), '0');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.textContent).toContain('Choose a sample count between 1 and 10.');
    });
  });

  it('treats cleared numeric year inputs as blank rather than invalid', async () => {
    const { input, pickButton, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'sample-count'), '1');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.error-summary')).toBeNull();
  });

  it('applies valid filters and reports matching count', async () => {
    const { input, pickButton, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await setInputValue(byId<HTMLInputElement>(container, 'sample-count'), '1');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.result-card__meta')).toBeNull();
    const heading = container.querySelector<HTMLElement>('#result-heading-0');
    expect(heading?.textContent).toMatch(/Third Coast|Fourth Estate/);
  });

  it('announces the live filter match count and recovers from zero matches', async () => {
    const { input, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('2 of 5 film(s) match your filters.');
    });
    expect(container.querySelector('#filter-match-count')?.textContent).toContain('2 of 5');

    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2005');
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2005');
    await waitFor(() => {
      expect(container.querySelector('#zero-filter-state')).not.toBeNull();
    });
    expect(container.textContent).toContain('No films match these filters.');
    expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(true);

    await fireEvent.click(byId<HTMLButtonElement>(container, 'clear-filters-button'));
    await waitFor(() => {
      expect(byId<HTMLInputElement>(container, 'year-from').value).toBe('');
      expect(byId<HTMLInputElement>(container, 'year-to').value).toBe('');
      expect(container.querySelector('#zero-filter-state')).toBeNull();
      expect(screen.getByRole('status').textContent).toContain('5 of 5 film(s) match your filters.');
    });
  });

  it('resets active year filters from the Filters section', async () => {
    const { input, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });

    const reset = byId<HTMLButtonElement>(container, 'reset-filters-button');
    expect(reset.disabled).toBe(true);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    const known = byId<HTMLInputElement>(container, 'require-known-year');
    expect(known.checked).toBe(true);
    await fireEvent.click(known);
    expect(known.checked).toBe(false);
    expect(reset.disabled).toBe(false);

    await fireEvent.click(reset);
    expect(byId<HTMLInputElement>(container, 'year-from').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'year-to').value).toBe('');
    expect(known.checked).toBe(true);
    expect(reset.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('Filters cleared.');
  });

  it('removes the Title contains field and never sends title_contains', async () => {
    class RecordingClient extends FakeCoreClient {
      filterRequests: Array<Filters | undefined> = [];
      pickOptions: RandomRequestOptions[] = [];

      override async countEligible(
        input: WatchlistFileInput,
        filters?: Filters,
        signal?: AbortSignal,
      ): Promise<number> {
        this.filterRequests.push(filters ? { ...filters } : undefined);
        return super.countEligible(input, filters, signal);
      }

      override async pickRandom(
        input: WatchlistFileInput,
        options: RandomRequestOptions,
        signal?: AbortSignal,
      ): Promise<RandomPickerOutput> {
        this.pickOptions.push({
          ...options,
          filters: options.filters ? { ...options.filters } : undefined,
        });
        return super.pickRandom(input, options, signal);
      }
    }
    const client = new RecordingClient();
    const { input, pickButton, container } = renderPage(client);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });

    const inputIds = Array.from(container.querySelectorAll('input')).map((element) => element.id);
    expect(inputIds).not.toContain('title-contains');
    expect(container.textContent).not.toContain('Title contains');
    expect(screen.queryByLabelText('Title contains')).toBeNull();

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('2 of 5 film(s) match your filters.');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#result-heading-0')).not.toBeNull();
    });

    expect(client.filterRequests.length).toBeGreaterThan(0);
    for (const filters of client.filterRequests) {
      if (filters) {
        expect(filters).not.toHaveProperty('title_contains');
      }
    }
    expect(client.pickOptions).toHaveLength(1);
    expect(client.pickOptions[0].filters).toEqual({ year_from: 2003, year_to: 2004 });
    expect(client.pickOptions[0].filters).not.toHaveProperty('title_contains');
  });

  it('hides native number spinners sitewide while keeping numeric input semantics', async () => {
    const cssCandidates = [
      resolve(process.cwd(), 'src', 'styles', 'base.css'),
      resolve(process.cwd(), 'web', 'src', 'styles', 'base.css'),
    ];
    const cssPath = cssCandidates.find((candidate) => existsSync(candidate));
    expect(cssPath).toBeTruthy();
    const css = readFileSync(cssPath!, 'utf8');
    expect(css).toMatch(
      /input\[type='number'\]\s*\{[^}]*appearance:\s*textfield;[^}]*-moz-appearance:\s*textfield;/,
    );
    expect(css).toMatch(
      /input\[type='number'\]::-webkit-outer-spin-button,\s*input\[type='number'\]::-webkit-inner-spin-button\s*\{[^}]*-webkit-appearance:\s*none;[^}]*margin:\s*0;/,
    );

    const { input, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    for (const id of ['year-from', 'year-to']) {
      const field = byId<HTMLInputElement>(container, id);
      expect(field.type).toBe('number');
      expect(field.getAttribute('inputmode')).toBe('numeric');
      expect(field.getAttribute('min')).toBe('0');
      expect(field.getAttribute('max')).toBe('9999');
    }
  });

  it('maps a zero-eligible pick failure to the zero-match state', async () => {
    class ZeroEligibleClient extends FakeCoreClient {
      calls = 0;

      override async countEligible(): Promise<number> {
        this.calls += 1;
        return this.calls === 1 ? 5 : 0;
      }

      override async pickRandom(): Promise<RandomPickerOutput> {
        throw new CoreError(
          'INSUFFICIENT_ELIGIBLE_FILMS',
          'Only 0 matching film(s) are available, but 1 were requested.',
        );
      }
    }
    const { input, pickButton, container } = renderPage(new ZeroEligibleClient());
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('5 of 5');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#zero-filter-state')).not.toBeNull();
    });
    expect(container.textContent).toContain('No films match these filters.');
  });

  it('maps pick failures to the sample count anchor', async () => {
    class FailingPickClient extends FakeCoreClient {
      override async pickRandom(): Promise<RandomPickerOutput> {
        throw new CoreError(
          'INSUFFICIENT_ELIGIBLE_FILMS',
          'Only 2 matching film(s) are available, but 3 were requested.',
        );
      }
    }
    const { input, pickButton, container } = renderPage(new FailingPickClient());
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await setInputValue(byId<HTMLInputElement>(container, 'sample-count'), '3');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'Only 2 matching film(s) are available',
      );
    });
    expect(container.querySelector('.error-summary a')?.getAttribute('href')).toBe('#sample-count');
  });

  it('ignores stale parse results from an earlier file selection', async () => {
    class RaceClient extends FakeCoreClient {
      calls = 0;
      release: (() => void) | null = null;

      override async parseWatchlist(
        input: WatchlistFileInput,
      ): Promise<ParsedWatchlistSummary> {
        this.calls += 1;
        if (this.calls === 1) {
          await new Promise<void>((resolve) => {
            this.release = resolve;
          });
        }
        return super.parseWatchlist(input);
      }
    }
    const client = new RaceClient();
    const { input, container } = renderPage(client);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(client.calls).toBe(1);
    });
    await selectFiles(input(), [fixtureFile('missing_year.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    client.release?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toContain('Found 3 film(s)');
    expect(container.textContent).not.toContain('Found 5 film(s)');
  });

  it('renders unknown years and unicode titles without HTML injection', async () => {
    const { input, pickButton, sampleInput, container } = renderPage();
    await selectFiles(input(), [fixtureFile('missing_year.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    await fireEvent.click(byId<HTMLInputElement>(container, 'require-known-year'));
    await setInputValue(sampleInput(), '3');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.textContent).toContain('Reptilia (Year unknown)');
    });

    await selectFiles(input(), [fixtureFile('xss_titles.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 4 film(s)');
    });
    await setInputValue(sampleInput(), '4');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.textContent).toContain('<script>window.__xss=1</script>');
    });
    expect(container.querySelector('.results script')).toBeNull();
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.results svg')).toBeNull();
  });

  it('never renders javascript URIs as links', async () => {
    const { input, pickButton, sampleInput, container } = renderPage();
    await selectFiles(input(), [fixtureFile('bad_uri_scheme.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 4 film(s)');
    });
    await setInputValue(sampleInput(), '4');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.result-card').length).toBe(4);
    });
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(container.querySelectorAll('.result-card a').length).toBe(0);
  });

  it('removes the file and resets state', async () => {
    const { input, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'remove-file-button'));
    await waitFor(() => {
      expect(container.textContent).not.toContain('Found 5 film(s)');
    });
    expect(input().value).toBe('');
  });

  it('uses h3 result headings under a persistent h2 results heading', async () => {
    const { input, pickButton, container } = renderPage();
    const resultsHeading = container.querySelector<HTMLHeadingElement>('#results-heading');
    expect(resultsHeading?.tagName).toBe('H2');
    expect(container.querySelector('.result-card')).toBeNull();

    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    const resultHeading = container.querySelector<HTMLHeadingElement>('#result-heading-0');
    expect(resultHeading?.tagName).toBe('H3');
    expect(container.querySelector('.result-card .film-poster[data-poster-placeholder="true"]')).not.toBeNull();
    expect(container.querySelector('.result-card .film-poster')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('announces a concise count-only status on the primary pick but titles on reroll', async () => {
    const { input, pickButton, rollAgainButton, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    const pickedTitle = container.querySelector('#result-heading-0')?.textContent ?? '';
    const status = screen.getByRole('status').textContent ?? '';
    expect(status).toBe('Picked 1 film(s) from 5 matching film(s).');
    expect(status).not.toContain(pickedTitle);

    rollAgainButton().focus();
    await fireEvent.click(rollAgainButton());
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Rolled again.');
    });
    expect(screen.getByRole('status').textContent).toMatch(/Rolled again\. Picked 1 film\(s\) from 5 matching film\(s\): .+\./);
    expect(document.activeElement).toBe(rollAgainButton());
  });

  it('does not echo errors into the polite status region', async () => {
    const { input, pickButton, container } = renderPage();
    await selectFiles(input(), [fixtureFile('watched.csv')]);
    await waitFor(() => {
      expect(container.querySelector('.error-summary')).not.toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe('');

    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2004');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2000');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'The "from" year must not be after the "to" year.',
      );
    });
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('ignores a cancelled follow-up eligibility count after the pick fails', async () => {
    class CancelledCountClient extends FakeCoreClient {
      picked = false;
      pendingCount = false;

      override async pickRandom(): Promise<RandomPickerOutput> {
        this.picked = true;
        throw new CoreError(
          'INSUFFICIENT_ELIGIBLE_FILMS',
          'Only 0 matching film(s) are available, but 1 were requested.',
        );
      }

      override countEligible(
        input: WatchlistFileInput,
        filters?: Parameters<FakeCoreClient['countEligible']>[1],
        signal?: AbortSignal,
      ): Promise<number> {
        if (!this.picked) {
          return super.countEligible(input, filters, signal);
        }
        this.pendingCount = true;
        return new Promise<number>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new CoreError('CANCELLED', 'The operation was cancelled.'));
          });
        });
      }
    }
    const client = new CancelledCountClient();
    const { input, pickButton, container } = renderPage(client);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(client.pendingCount).toBe(true);
    });
    await selectFiles(input(), [fixtureFile('missing_year.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(container.querySelector('#zero-filter-state')).toBeNull();
    expect(pickButton().disabled).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('Loaded watchlist');
  });

  it('ignores a resolving follow-up eligibility count when the pick is superseded', async () => {
    class ResolvingCountClient extends FakeCoreClient {
      picked = false;
      pendingCount = false;

      override async pickRandom(): Promise<RandomPickerOutput> {
        this.picked = true;
        throw new CoreError(
          'INSUFFICIENT_ELIGIBLE_FILMS',
          'Only 0 matching film(s) are available, but 1 were requested.',
        );
      }

      override countEligible(
        input: WatchlistFileInput,
        filters?: Parameters<FakeCoreClient['countEligible']>[1],
        signal?: AbortSignal,
      ): Promise<number> {
        if (!this.picked) {
          return super.countEligible(input, filters, signal);
        }
        this.pendingCount = true;
        return new Promise<number>((resolve) => {
          signal?.addEventListener('abort', () => resolve(0));
        });
      }
    }
    const client = new ResolvingCountClient();
    const { input, pickButton, container } = renderPage(client);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(client.pendingCount).toBe(true);
    });
    await selectFiles(input(), [fixtureFile('missing_year.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(container.querySelector('#zero-filter-state')).toBeNull();
    expect(pickButton().disabled).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('Loaded watchlist');
  });

  it('provides labelled sample-count steppers that clamp at 1 and 10', async () => {
    const { input, sampleInput, container } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    const decrease = screen.getByRole('button', { name: 'Decrease sample count' });
    const increase = screen.getByRole('button', { name: 'Increase sample count' });
    expect(sampleInput().hidden).toBe(false);
    expect(sampleInput().type).toBe('number');
    expect(sampleInput().getAttribute('inputmode')).toBe('numeric');
    expect(sampleInput().getAttribute('min')).toBe('1');
    expect(sampleInput().getAttribute('max')).toBe('10');
    expect(decrease.getAttribute('aria-disabled')).toBe('true');
    expect(decrease.hasAttribute('disabled')).toBe(false);

    await fireEvent.click(increase);
    await fireEvent.click(increase);
    expect(sampleInput().value).toBe('3');
    expect(decrease.getAttribute('aria-disabled')).toBeNull();

    await setInputValue(sampleInput(), '10');
    await waitFor(() => {
      expect(increase.getAttribute('aria-disabled')).toBe('true');
    });
    await fireEvent.click(increase);
    expect(sampleInput().value).toBe('10');
    expect(increase.hasAttribute('disabled')).toBe(false);
  });
});
