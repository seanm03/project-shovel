import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import RandomPage from '../../src/routes/random/RandomPage.svelte';
import {
  FakeCoreClient,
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
      expect(container.textContent).toContain('1 of 2 matching film(s)');
    });
    const heading = container.querySelector<HTMLElement>('#result-heading-0');
    expect(heading?.textContent).toMatch(/Third Coast|Fourth Estate/);
  });

  it('renders unknown years and unicode titles without HTML injection', async () => {
    const { input, pickButton, sampleInput, container } = renderPage();
    await selectFiles(input(), [fixtureFile('missing_year.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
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
});
