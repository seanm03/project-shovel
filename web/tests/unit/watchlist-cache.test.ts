import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import RandomPage from '../../src/routes/random/RandomPage.svelte';
import {
  FakeCoreClient,
  WATCHLIST_CACHE_STORAGE_KEY,
  loadStoredWatchlist,
  saveStoredWatchlist,
  type CoreClient,
} from '../../src/lib/core';
import { byId, fixtureBytes, fixtureFile, selectFiles, textFile } from './helpers';

const SAVED_AT = Date.UTC(2026, 11, 20, 12, 0, 0);

function fixtureText(name: string): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(fixtureBytes(name));
}

function renderPage(client: CoreClient = new FakeCoreClient()) {
  const result = render(RandomPage, { props: { client } });
  const input = () => byId<HTMLInputElement>(result.container, 'random-watchlist-file');
  return { ...result, input };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Random watchlist browser cache', () => {
  it('restores a saved watchlist on mount, announces the saved date, and removes it with Remove file', async () => {
    saveStoredWatchlist({
      filename: 'watchlist.csv',
      text: fixtureText('valid_small.csv'),
      savedAt: SAVED_AT,
    });
    const { container, input } = renderPage();
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    expect(byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent).toContain(
      'Loaded from saved watchlist (saved 2026-12-20).',
    );
    expect(byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent).toContain(
      'Remove file to delete the saved watchlist copy',
    );
    expect(container.querySelector('#pick-button')?.hasAttribute('disabled')).toBe(false);
    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      'Loaded saved watchlist from this device (saved 2026-12-20).',
    );
    expect(input().value).toBe('');

    await fireEvent.click(byId<HTMLButtonElement>(container, 'remove-file-button'));
    await waitFor(() => {
      expect(container.querySelector('#random-watchlist-cache-status')).toBeNull();
    });
    expect(loadStoredWatchlist()).toBeNull();
  });

  it('keeps the renamed-file confirmation gate for a restored saved file', async () => {
    saveStoredWatchlist({
      filename: 'my-watchlist.csv',
      text: fixtureText('my-watchlist.csv'),
      savedAt: SAVED_AT,
    });
    const { container } = renderPage();
    const confirm = await waitFor(() =>
      byId<HTMLInputElement>(container, 'random-watchlist-file-confirm'),
    );
    expect(confirm.checked).toBe(false);
    expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(true);
    await fireEvent.click(confirm);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);
    });
  });

  it('saves a newly uploaded watchlist byte-for-byte, replaces it on a newer upload, and keeps it on parse errors', async () => {
    const { container, input } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    const first = loadStoredWatchlist();
    expect(first?.filename).toBe('watchlist.csv');
    expect(first?.text).toBe(fixtureText('valid_small.csv'));
    expect(byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent).toContain(
      'Saved in this browser (saved ',
    );
    expect(byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent).not.toContain(
      'Loaded from saved watchlist',
    );

    await selectFiles(input(), [fixtureFile('export.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(loadStoredWatchlist()?.text).toBe(fixtureText('export.csv'));
    });

    await selectFiles(input(), [fixtureFile('watched.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('This file is watched.csv, not watchlist.csv.');
    });
    expect(loadStoredWatchlist()?.text).toBe(fixtureText('export.csv'));
    expect(byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent).toContain(
      'still stored in this browser',
    );
    expect(byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent).toContain(
      'Reload the page to restore it',
    );
  });

  it('keeps the saved-watchlist hint on client-side upload errors instead of hiding it', async () => {
    const { container, input } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    const savedAt = loadStoredWatchlist()?.savedAt;
    expect(savedAt).toBeDefined();
    await selectFiles(input(), [textFile('notes.txt', 'not a csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Choose a .csv file exported from Letterboxd.');
    });
    expect(loadStoredWatchlist()?.savedAt).toBe(savedAt);
    const hint = byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent;
    expect(hint).toContain('still stored in this browser');
    expect(hint).not.toContain('Saved in this browser');
  });

  it('preserves a UTF-8 BOM and CRLF bytes across save and restore', async () => {
    const original = fixtureBytes('bom_utf8.csv');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(original);
    saveStoredWatchlist({ filename: 'watchlist.csv', text, savedAt: SAVED_AT });
    const { container } = renderPage();
    await waitFor(() => {
      expect(container.querySelector('.stats-summary')).not.toBeNull();
    });
    const restoredBytes = new TextEncoder().encode(loadStoredWatchlist()?.text ?? '');
    expect(Array.from(restoredBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(Array.from(restoredBytes)).toEqual(Array.from(original));
  });

  it('shows a warning hint and keeps the file usable when browser storage fails', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const { container, input } = renderPage();
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    const hint = byId<HTMLElement>(container, 'random-watchlist-cache-status').textContent ?? '';
    expect(hint).toContain('could not be saved in this browser');
    expect(hint).toContain('stays loaded for this visit');
    expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);
    expect(loadStoredWatchlist()).toBeNull();
  });

  it('ignores and removes corrupt saved records', async () => {
    localStorage.setItem(WATCHLIST_CACHE_STORAGE_KEY, '{"v":1,"filename":"watchlist.csv"}');
    const { container } = renderPage();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('.stats-summary')).toBeNull();
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(localStorage.getItem(WATCHLIST_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('does not cache watchlists in remote HTTP mode', async () => {
    const remoteClient = new Proxy(new FakeCoreClient(), {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as CoreClient;
    const { container, input } = renderPage(remoteClient);
    await selectFiles(input(), [fixtureFile('valid_small.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    expect(loadStoredWatchlist()).toBeNull();
    expect(container.querySelector('#random-watchlist-cache-status')).toBeNull();

    await selectFiles(input(), [textFile('other.csv', 'nope')]);
    await waitFor(() => {
      expect(container.querySelector('.error-summary')).not.toBeNull();
    });
    expect(loadStoredWatchlist()).toBeNull();
  });
});
