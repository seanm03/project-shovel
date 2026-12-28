import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import GroupPage from '../../src/routes/group/GroupPage.svelte';
import {
  CoreError,
  FakeCoreClient,
  type GroupRequestOptions,
  type GroupWatchlistOutput,
  type ParsedWatchlistSummary,
  type ParticipantFileInput,
  type WatchlistFileInput,
} from '../../src/lib/core';
import { byId, fixtureFile, selectFiles, setInputValue, textFile } from './helpers';

function renderPage(client = new FakeCoreClient()) {
  const result = render(GroupPage, { props: { client } });
  const compareButton = () => byId<HTMLButtonElement>(result.container, 'compare-button');
  const addButton = () => byId<HTMLButtonElement>(result.container, 'add-participant-button');
  const thresholdInput = () => byId<HTMLInputElement>(result.container, 'overlap-threshold');
  const rowFileInput = (id: number) =>
    byId<HTMLInputElement>(result.container, `participant-file-${id}`);
  const rowLabelInput = (id: number) =>
    byId<HTMLInputElement>(result.container, `participant-label-${id}`);
  return {
    ...result,
    compareButton,
    addButton,
    thresholdInput,
    rowFileInput,
    rowLabelInput,
  };
}

describe('GroupPage', () => {
  it('describes local comparison without claiming nothing is stored', () => {
    const { container } = renderPage();
    expect(container.textContent).toContain(
      'Everything is compared in your browser; your watchlist files are never uploaded.',
    );
    expect(container.textContent).toContain('An optional TMDB token can be saved in this browser.');
    expect(container.textContent).not.toContain('nothing is uploaded or stored');
  });

  it('starts with two participants and disables remove below two', async () => {
    const { container, addButton } = renderPage();
    expect(container.querySelectorAll('.participant-row').length).toBe(2);
    expect(byId<HTMLButtonElement>(container, 'remove-participant-1').disabled).toBe(true);
    expect(byId<HTMLButtonElement>(container, 'remove-participant-2').disabled).toBe(true);

    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(3);
    });
    expect(document.activeElement?.id).toBe('participant-label-3');
    expect(byId<HTMLButtonElement>(container, 'remove-participant-2').disabled).toBe(false);
    expect(byId<HTMLButtonElement>(container, 'remove-participant-1').disabled).toBe(false);
  });

  it('moves focus when removing a participant', async () => {
    const { container, addButton } = renderPage();
    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(3);
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'remove-participant-2'));
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(2);
    });
    expect(document.activeElement?.id).toBe('add-participant-button');
  });

  it('prefills labels from filenames and validates empty and duplicate labels', async () => {
    const { container, rowFileInput, rowLabelInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect(rowLabelInput(1).value).toBe('watchlist-alice');
      expect(rowLabelInput(2).value).toBe('watchlist-bob');
    });

    await setInputValue(rowLabelInput(2), 'watchlist-alice');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.textContent).toContain('Labels must be unique (case-insensitive)');
    });
    expect(document.activeElement).toBe(container.querySelector('.error-summary'));

    await setInputValue(rowLabelInput(2), '   ');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.textContent).toContain('Enter a label for participant 2.');
    });
  });

  it('enforces a maximum of ten participants', async () => {
    const { container, addButton } = renderPage();
    for (let i = 0; i < 8; i += 1) {
      await fireEvent.click(addButton());
    }
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(10);
    });
    expect(addButton().disabled).toBe(true);
    expect(container.textContent).toContain('Maximum of 10 participants reached.');
  });

  it('creates one participant per file with deduplicated filename-stem labels', async () => {
    const { container, rowLabelInput } = renderPage();
    const multi = byId<HTMLInputElement>(container, 'group-multi-files');
    const alice = fixtureFile('group_alice.csv', 'watchlist-alice.csv');
    const bobBytes = fixtureFile('group_bob.csv', 'watchlist-bob.csv');
    const bobAsWatchlist = new File([''], 'watchlist.csv', { type: 'text/csv' });
    Object.defineProperty(bobAsWatchlist, 'arrayBuffer', {
      value: () => bobBytes.arrayBuffer(),
    });
    const aliceAsWatchlist = new File([''], 'watchlist.csv', { type: 'text/csv' });
    Object.defineProperty(aliceAsWatchlist, 'arrayBuffer', {
      value: () => alice.arrayBuffer(),
    });
    await selectFiles(multi, [aliceAsWatchlist, bobAsWatchlist]);
    await waitFor(() => {
      expect(rowLabelInput(1).value).toBe('watchlist');
      expect(rowLabelInput(2).value).toBe('watchlist (2)');
    });
    expect(container.querySelectorAll('.participant-row').length).toBe(2);
  });

  it('gates the primary action until every renamed file is confirmed', async () => {
    const { container, rowFileInput, compareButton, rowLabelInput } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('my-watchlist.csv')]);
    await waitFor(() => {
      expect(container.querySelector('#participant-file-2-confirm')).not.toBeNull();
    });
    expect(rowLabelInput(2).value).toBe('my-watchlist');
    expect(compareButton().disabled).toBe(true);
    const confirm = byId<HTMLInputElement>(container, 'participant-file-2-confirm');
    await fireEvent.click(confirm);
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
  });

  it('clamps the threshold between 2 and the participant count', async () => {
    const { container, thresholdInput, addButton } = renderPage();
    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(3);
    });
    const input = thresholdInput();
    expect(input.type).toBe('number');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    await setInputValue(input, '5');
    await waitFor(() => {
      expect(input.value).toBe('3');
    });
    await setInputValue(input, '1');
    await waitFor(() => {
      expect(input.value).toBe('2');
    });
    expect(container.textContent).toContain('Films that show up in at least 2 of the 3 watchlists');
  });

  it('finds overlapping films, renders an accessible sortable table, and re-runs on threshold change', async () => {
    const { container, rowFileInput, addButton, compareButton, thresholdInput } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(3);
    });
    await selectFiles(rowFileInput(3), [fixtureFile('group_carol.csv', 'watchlist-carol.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });

    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    const rows = () =>
      Array.from(container.querySelectorAll('tbody tr')).map((row) => row.textContent ?? '');
    expect(rows().length).toBe(3);
    expect(rows()[0]).toContain('Charlie Meridian');
    expect(rows()[1]).toContain('Delta Orchard');
    expect(rows()[2]).toContain('Bravo Junction');
    const whoLists = Array.from(container.querySelectorAll('tbody tr td ul.ps-who[aria-label="Participants"]'));
    expect(whoLists.length).toBe(3);
    const whoNames = (index: number) =>
      Array.from(whoLists[index].querySelectorAll(':scope > li.ps-chip')).map(
        (item) => item.textContent,
      );
    expect(whoNames(0)).toEqual(['watchlist-alice', 'watchlist-bob', 'watchlist-carol']);
    expect(whoNames(1)).toEqual(['watchlist-alice', 'watchlist-bob', 'watchlist-carol']);
    expect(whoNames(2)).toEqual(['watchlist-alice', 'watchlist-bob']);
    expect(container.querySelector('.ps-who__sep')).toBeNull();
    expect(thresholdInput().value).toBe('2');
    expect(container.querySelector('caption')?.textContent).toContain(
      'Films that appear in at least 2 of 3 watchlists',
    );
    expect(document.activeElement?.id).toBe('overlap-results-heading');

    const scroll = container.querySelector<HTMLElement>('[role="region"]');
    expect(scroll?.getAttribute('tabindex')).toBe('0');
    expect(scroll?.getAttribute('aria-label')).toBe('Overlap results table');

    const headers = Array.from(container.querySelectorAll('thead th'));
    expect(headers[0].getAttribute('aria-sort')).toBe('none');
    expect(headers[2].getAttribute('aria-sort')).toBe('descending');
    expect(headers[3].getAttribute('aria-sort')).toBeNull();

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('thead th button'));
    await fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(headers[0].getAttribute('aria-sort')).toBe('ascending');
    });
    expect(rows()[0]).toContain('Bravo Junction');
    expect(screen.getByRole('status').textContent).toContain('Sorted by film title, ascending.');
    await fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(headers[0].getAttribute('aria-sort')).toBe('descending');
    });
    expect(rows()[0]).toContain('Delta Orchard');

    await fireEvent.click(buttons[1]);
    await waitFor(() => {
      expect(headers[1].getAttribute('aria-sort')).toBe('ascending');
    });
    expect(rows()[0]).toContain('Bravo Junction');

    await fireEvent.click(buttons[2]);
    await waitFor(() => {
      expect(headers[2].getAttribute('aria-sort')).toBe('descending');
    });

    const threshold = thresholdInput();
    await setInputValue(threshold, '3');
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
      expect(container.querySelector('caption')?.textContent).toContain(
        'Films that appear in at least 3 of 3 watchlists',
      );
    });
    expect(rows().length).toBe(2);
  });

  it('shows distinct empty states for disjoint and empty watchlists', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    const a = textFile(
      'watchlist-a.csv',
      'Date,Name,Year,Letterboxd URI\n2024-01-01,Only A,2000,https://boxd.it/oa01\n',
    );
    const b = textFile(
      'watchlist-b.csv',
      'Date,Name,Year,Letterboxd URI\n2024-01-01,Only B,2001,https://boxd.it/ob02\n',
    );
    await selectFiles(rowFileInput(1), [a]);
    await selectFiles(rowFileInput(2), [b]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 1 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.textContent).toContain('No film appears in at least 2 of the 2 watchlists.');
    });

    await selectFiles(rowFileInput(1), [fixtureFile('group_one_empty.csv', 'watchlist-empty1.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_one_empty.csv', 'watchlist-empty2.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 0 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.textContent).toContain('These watchlists contain no films to compare.');
    });
  });

  it('validates missing labels in the error summary and disables compare until files are ready', async () => {
    const { container, compareButton, rowFileInput, rowLabelInput } = renderPage();
    expect(compareButton().disabled).toBe(true);
    expect(container.querySelector('.error-summary')).toBeNull();

    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await setInputValue(rowLabelInput(1), '   ');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.textContent).toContain('Enter a label for participant 1.');
    });
    expect(document.activeElement).toBe(container.querySelector('.error-summary'));
  });

  it('renders XSS titles in the overlap table as literal text', async () => {
    const { container, rowFileInput, rowLabelInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('xss_titles.csv', 'watchlist-xss1.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('xss_titles.csv', 'watchlist-xss2.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    expect(rowLabelInput(1).value).toBe('watchlist-xss1');
    await setInputValue(rowLabelInput(2), 'Second copy');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    expect(container.querySelector('tbody')?.textContent).toContain('<script>window.__xss=1</script>');
    expect(container.querySelector('table script')).toBeNull();
    expect(container.querySelector('table img')).toBeNull();
  });

  it('starts over and resets all state', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'start-over-button'));
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
      expect(container.querySelectorAll('.participant-row').length).toBe(2);
    });
    expect(document.activeElement?.id).toBe('group-heading');
  });

  it('re-clamps the threshold when a participant is removed and invalidates stale results', async () => {
    const { container, rowFileInput, compareButton, thresholdInput, addButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(3);
    });
    await selectFiles(rowFileInput(3), [fixtureFile('group_carol.csv', 'watchlist-carol.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    await setInputValue(thresholdInput(), '3');
    expect(thresholdInput().value).toBe('3');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });

    await fireEvent.click(byId<HTMLButtonElement>(container, 'remove-participant-3'));
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(2);
    });
    expect(thresholdInput().value).toBe('2');
    expect(container.querySelector('table')).toBeNull();
    expect(compareButton().disabled).toBe(false);
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    expect(container.querySelector('caption')?.textContent).toContain(
      'Films that appear in at least 2 of 2 watchlists',
    );
  });

  it('invalidates comparison results when participant inputs change', async () => {
    const { container, rowFileInput, rowLabelInput, compareButton, addButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    await setInputValue(rowLabelInput(1), 'Alice');
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
    });

    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
    });
  });

  it('deduplicates labels at the 50-character cap without truncating the suffix', async () => {
    const { container, rowLabelInput } = renderPage();
    const multi = byId<HTMLInputElement>(container, 'group-multi-files');
    const name = `${'x'.repeat(50)}.csv`;
    await selectFiles(multi, [
      textFile(name, 'Date,Name,Year,Letterboxd URI\n2024-01-01,A,2000,https://boxd.it/a1\n'),
      textFile(name, 'Date,Name,Year,Letterboxd URI\n2024-01-01,B,2001,https://boxd.it/b1\n'),
    ]);
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(2);
    });
    const first = rowLabelInput(1).value;
    const second = rowLabelInput(2).value;
    expect(first).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(50);
    expect(second.length).toBeLessThanOrEqual(50);
    expect(first).toBe('x'.repeat(50));
    expect(second).toBe(`${'x'.repeat(46)} (2)`);
  });

  it('validates multi-file uploads before reading and reports overflow files', async () => {
    const { container } = renderPage();
    const multi = byId<HTMLInputElement>(container, 'group-multi-files');
    const valid = 'Date,Name,Year,Letterboxd URI\n2024-01-01,A,2000,https://boxd.it/a1\n';
    await selectFiles(multi, [
      textFile('notes.txt', 'not csv'),
      textFile('watchlist-bad.csv', valid),
    ]);
    await waitFor(() => {
      expect(container.textContent).toContain('Choose a .csv file exported from Letterboxd.');
    });
    expect(container.querySelector('.error-summary')).not.toBeNull();

    await fireEvent.click(byId<HTMLButtonElement>(container, 'start-over-button'));
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(2);
    });
    const files = Array.from({ length: 11 }, (_, index) =>
      textFile(`watchlist-${index}.csv`, valid),
    );
    await selectFiles(multi, files);
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(10);
    });
    expect(container.querySelector('.error-summary')?.textContent).toContain(
      '1 file(s) were not added',
    );
  });

  it('accumulates invalid-file, overflow, and parse errors in one multi-file batch', async () => {
    const { container } = renderPage();
    const multi = byId<HTMLInputElement>(container, 'group-multi-files');
    const valid = 'Date,Name,Year,Letterboxd URI\n2024-01-01,A,2000,https://boxd.it/a1\n';
    const files = [
      textFile('notes.txt', 'not csv'),
      textFile('broken.csv', ''),
      ...Array.from({ length: 9 }, (_, index) =>
        textFile(`watchlist-${index}.csv`, valid),
      ),
    ];
    await selectFiles(multi, files);
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'The file is empty or contains only whitespace.',
      );
    });
    const summary = container.querySelector('.error-summary');
    expect(summary?.textContent).toContain('Choose a .csv file exported from Letterboxd.');
    expect(summary?.textContent).toContain('1 file(s) were not added');
    expect(summary?.textContent).toContain('The file is empty or contains only whitespace.');
    expect(summary?.querySelectorAll('li').length).toBe(3);
  });

  it('retains the cleared-results notice through row file and error paths', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });

    await selectFiles(rowFileInput(1), [fixtureFile('group_carol.csv', 'watchlist-carol.csv')]);
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('Loaded');
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );

    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    await selectFiles(rowFileInput(2), [textFile('notes.txt', 'not csv')]);
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
    });
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'Choose a .csv file exported from Letterboxd.',
      );
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );
  });

  it('retains the cleared-results notice through confirm toggle and participant removal', async () => {
    const { container, rowFileInput, compareButton, addButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'renamed-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'renamed-bob.csv')]);
    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(3);
    });
    await selectFiles(rowFileInput(3), [fixtureFile('group_carol.csv', 'renamed-carol.csv')]);
    await waitFor(() => {
      expect(container.querySelector('#participant-file-3-confirm')).not.toBeNull();
    });
    for (const id of [1, 2, 3]) {
      await fireEvent.click(byId<HTMLInputElement>(container, `participant-file-${id}-confirm`));
    }
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });

    await fireEvent.click(byId<HTMLInputElement>(container, 'participant-file-1-confirm'));
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );

    await fireEvent.click(byId<HTMLInputElement>(container, 'participant-file-1-confirm'));
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });

    await fireEvent.click(byId<HTMLButtonElement>(container, 'remove-participant-3'));
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toContain('Participant removed.');
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );
  });

  it('moves focus to the error target when activating ErrorSummary links', async () => {
    class GroupFailingClient extends FakeCoreClient {
      override async compareWatchlists(): Promise<GroupWatchlistOutput> {
        throw new CoreError('INTERNAL_ERROR', 'The comparison could not be completed.');
      }
    }
    const { container, rowFileInput, rowLabelInput, compareButton } = renderPage(
      new GroupFailingClient(),
    );
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await setInputValue(rowLabelInput(1), '   ');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')).not.toBeNull();
    });
    const labelLink = container.querySelector<HTMLAnchorElement>(
      '.error-summary a[href="#participant-label-1"]',
    );
    expect(labelLink).not.toBeNull();
    await fireEvent.click(labelLink!);
    expect(document.activeElement?.id).toBe('participant-label-1');

    await setInputValue(rowLabelInput(1), 'Alice');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary a[href="#group-controls"]')).not.toBeNull();
    });
    const controlsLink = container.querySelector<HTMLAnchorElement>(
      '.error-summary a[href="#group-controls"]',
    );
    await fireEvent.click(controlsLink!);
    expect(document.activeElement?.id).toBe('group-controls');

    await selectFiles(rowFileInput(2), [textFile('notes.txt', 'not csv')]);
    await waitFor(() => {
      expect(container.querySelector('.error-summary a[href="#participant-file-2"]')).not.toBeNull();
    });
    const fileLink = container.querySelector<HTMLAnchorElement>(
      '.error-summary a[href="#participant-file-2"]',
    );
    await fireEvent.click(fileLink!);
    expect(document.activeElement?.id).toBe('participant-file-2');
  });

  it('preserves the sort order and threshold focus when re-comparing on threshold change', async () => {
    const { container, rowFileInput, compareButton, thresholdInput, addButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await fireEvent.click(addButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.participant-row').length).toBe(3);
    });
    await selectFiles(rowFileInput(3), [fixtureFile('group_carol.csv', 'watchlist-carol.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    const headers = Array.from(container.querySelectorAll('thead th'));
    const titleButton = headers[0].querySelector<HTMLButtonElement>('button')!;
    await fireEvent.click(titleButton);
    await waitFor(() => {
      expect(headers[0].getAttribute('aria-sort')).toBe('ascending');
    });
    const threshold = thresholdInput();
    threshold.focus();
    await setInputValue(threshold, '3');
    await waitFor(() => {
      expect(container.querySelector('caption')?.textContent).toContain(
        'Films that appear in at least 3 of 3 watchlists',
      );
    });
    expect(headers[0].getAttribute('aria-sort')).toBe('ascending');
    const filmTitles = Array.from(
      container.querySelectorAll('tbody tr td:first-child .ps-film-cell__title [dir="auto"]'),
    ).map((cell) => (cell.textContent ?? '').trim());
    expect(filmTitles.length).toBeGreaterThan(0);
    expect(filmTitles[0]).toBe('Charlie Meridian');
    expect(filmTitles).toEqual(
      [...filmTitles].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1)),
    );
    expect(document.activeElement?.id).toBe('overlap-threshold');
  });

  it('gates compare until every renamed file is confirmed', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('my-watchlist.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('export.csv')]);
    await waitFor(() => {
      expect(container.querySelector('#participant-file-1-confirm')).not.toBeNull();
      expect(container.querySelector('#participant-file-2-confirm')).not.toBeNull();
    });
    expect(compareButton().disabled).toBe(true);
    await fireEvent.click(byId<HTMLInputElement>(container, 'participant-file-1-confirm'));
    expect(compareButton().disabled).toBe(true);
    await fireEvent.click(byId<HTMLInputElement>(container, 'participant-file-2-confirm'));
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
  });

  it('maps threshold errors from the core to the threshold field', async () => {
    class ThresholdFailingClient extends FakeCoreClient {
      override async compareWatchlists(
        _participants: ParticipantFileInput[],
        _options: GroupRequestOptions,
      ): Promise<GroupWatchlistOutput> {
        throw new CoreError(
          'THRESHOLD_EXCEEDS_PARTICIPANTS',
          'The threshold 3 exceeds the participant count 2.',
        );
      }
    }
    const { container, rowFileInput, compareButton } = renderPage(new ThresholdFailingClient());
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'The threshold 3 exceeds the participant count 2.',
      );
    });
    const errorLink = container.querySelector<HTMLAnchorElement>('.error-summary a');
    expect(errorLink?.getAttribute('href')).toBe('#overlap-threshold');
    await fireEvent.click(errorLink!);
    expect(document.activeElement).toBe(byId<HTMLInputElement>(container, 'overlap-threshold'));
  });

  it('ignores stale per-row parse results', async () => {
    class RaceClient extends FakeCoreClient {
      calls = 0;
      release: (() => void) | null = null;

      override async parseWatchlist(input: WatchlistFileInput): Promise<ParsedWatchlistSummary> {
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
    const { container, rowFileInput } = renderPage(client);
    await selectFiles(rowFileInput(1), [fixtureFile('valid_small.csv', 'watchlist-one.csv')]);
    await waitFor(() => {
      expect(client.calls).toBe(1);
    });
    await selectFiles(rowFileInput(1), [fixtureFile('missing_year.csv', 'watchlist-two.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    client.release?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toContain('Found 3 film(s)');
    expect(container.textContent).not.toContain('Found 5 film(s)');
  });

  it('makes the group controls focusable and keeps errors out of the status region', async () => {
    const { container, compareButton, rowFileInput, rowLabelInput } = renderPage();
    const controls = byId<HTMLElement>(container, 'group-controls');
    expect(controls.getAttribute('tabindex')).toBe('-1');
    controls.focus();
    expect(document.activeElement).toBe(controls);

    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await setInputValue(rowLabelInput(1), '   ');
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'Enter a label for participant 1.',
      );
    });
    const status = screen.getByRole('status').textContent ?? '';
    expect(status).not.toContain('Enter a label');
    expect(status).not.toContain('Fix the highlighted');
  });

  it('announces explicitly when editing participants clears visible results', async () => {
    const { container, rowFileInput, rowLabelInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    await setInputValue(rowLabelInput(1), 'Alice');
    await waitFor(() => {
      expect(container.querySelector('table')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );
  });

  it('exports the visible sorted table order and refreshes it on recompare', async () => {
    const blobs: Blob[] = [];
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return 'blob:group-export';
      },
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      const { container, rowFileInput, compareButton, thresholdInput } = renderPage();
      const exportButton = () => container.querySelector<HTMLButtonElement>('#export-group-csv');
      await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
      await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
      await waitFor(() => {
        expect(compareButton().disabled).toBe(false);
      });
      expect(exportButton()).toBeNull();

      await fireEvent.click(compareButton());
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      });
      expect(exportButton()).not.toBeNull();
      expect(exportButton()!.getAttribute('aria-describedby')).toBe('export-group-hint');

      await fireEvent.click(exportButton()!);
      expect(screen.getByRole('status').textContent).toBe(
        'Exported 3 film(s) to project-shovel-group-common-films.csv.',
      );
      const firstCsv = await blobs[0].text();
      const firstLines = firstCsv.split('\r\n');
      expect(firstLines[0]).toBe('Title,Year,Letterboxd URI,Overlap Count,Participants');
      expect(firstLines[1]).toContain('"Bravo Junction"');
      expect(firstLines[1]).toContain('"2"');
      expect(firstLines[1]).toContain('"watchlist-alice; watchlist-bob"');
      expect(firstLines[2]).toContain('"Charlie Meridian"');

      const titleButton = container.querySelector<HTMLButtonElement>('thead th button')!;
      await fireEvent.click(titleButton);
      await waitFor(() => {
        expect(container.querySelector('thead th')?.getAttribute('aria-sort')).toBe('ascending');
      });
      await fireEvent.click(titleButton);
      await waitFor(() => {
        expect(container.querySelector('thead th')?.getAttribute('aria-sort')).toBe('descending');
      });
      await fireEvent.click(exportButton()!);
      const sortedLines = (await blobs[1].text()).split('\r\n');
      expect(sortedLines[1]).toContain('"Delta Orchard"');

      await setInputValue(thresholdInput(), '2');
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toContain(
          '3 film(s) appear in at least 2 of 2 watchlists.',
        );
      });
      await fireEvent.click(exportButton()!);
      const refreshedLines = (await blobs[2].text()).split('\r\n').filter((line) => line !== '');
      expect(refreshedLines).toHaveLength(4);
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

  class ManualCompareClient extends FakeCoreClient {
    pending: Array<{
      signal?: AbortSignal;
      participants: ParticipantFileInput[];
      options: GroupRequestOptions;
      resolve: (output: GroupWatchlistOutput) => void;
    }> = [];

    override compareWatchlists(
      participants: ParticipantFileInput[],
      options: GroupRequestOptions,
      signal?: AbortSignal,
    ): Promise<GroupWatchlistOutput> {
      return new Promise<GroupWatchlistOutput>((resolve) => {
        this.pending.push({ signal, participants, options, resolve });
      });
    }

    async release(index: number): Promise<void> {
      const entry = this.pending[index];
      entry.resolve(await super.compareWatchlists(entry.participants, entry.options));
    }
  }

  it('aborts an in-flight comparison when participant inputs change and discards stale results', async () => {
    const client = new ManualCompareClient();
    const { container, rowFileInput, rowLabelInput, compareButton } = renderPage(client);
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(client.pending).toHaveLength(1);
    });
    expect(client.pending[0].signal?.aborted).toBe(false);
    expect(compareButton().textContent).toBe('Comparing…');

    await setInputValue(rowLabelInput(1), 'Alice');
    await waitFor(() => {
      expect(client.pending[0].signal?.aborted).toBe(true);
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );
    expect(compareButton().textContent).toBe('Find common films');

    await client.release(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('table')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );

    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(client.pending).toHaveLength(2);
    });
    await client.release(1);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    expect(screen.getByRole('status').textContent).toContain('appear in at least 2 of 2 watchlists');
    expect(screen.getByRole('status').textContent).not.toContain('Results cleared.');
  });

  it('aborts an in-flight comparison when the threshold changes', async () => {
    const client = new ManualCompareClient();
    const { rowFileInput, thresholdInput, compareButton } = renderPage(client);
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(client.pending).toHaveLength(1);
    });
    await setInputValue(thresholdInput(), '2');
    await waitFor(() => {
      expect(client.pending[0].signal?.aborted).toBe(true);
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );
    expect(compareButton().textContent).toBe('Find common films');
  });

  it('keeps a superseding comparison active when a stale one settles', async () => {
    const client = new ManualCompareClient();
    const { container, rowFileInput, rowLabelInput, compareButton } = renderPage(client);
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(client.pending).toHaveLength(1);
    });
    await setInputValue(rowLabelInput(1), 'Alice');
    await waitFor(() => {
      expect(client.pending[0].signal?.aborted).toBe(true);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(client.pending).toHaveLength(2);
    });
    expect(compareButton().textContent).toBe('Comparing…');

    await client.release(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(compareButton().textContent).toBe('Comparing…');
    expect(compareButton().disabled).toBe(true);
    expect(container.querySelector('table')).toBeNull();

    await client.release(1);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
      expect(compareButton().textContent).toBe('Find common films');
    });
  });

  it('keeps the cleared-results notice when a later multi-file parse fails', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    const multi = byId<HTMLInputElement>(container, 'group-multi-files');
    await selectFiles(multi, [
      fixtureFile('group_carol.csv', 'watchlist-carol.csv'),
      textFile('broken.csv', ''),
    ]);
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'The file is empty or contains only whitespace.',
      );
    });
    expect(screen.getByRole('status').textContent).toContain(
      'Results cleared. Compare again to refresh.',
    );
  });

  it('renders decorative poster thumbnails in the table without img or svg', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect((container.textContent?.match(/Found 4 film\(s\)/g) ?? []).length).toBe(2);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    const posters = container.querySelectorAll('.film-poster[data-poster-variant="thumb"]');
    expect(posters.length).toBe(3);
    for (const poster of posters) {
      expect(poster.getAttribute('aria-hidden')).toBe('true');
      expect(poster.getAttribute('data-poster-placeholder')).toBe('true');
    }
    expect(container.querySelector('table img')).toBeNull();
    expect(container.querySelector('table svg')).toBeNull();
    expect(container.querySelector('table [style]')).toBeNull();
  });

  class LargeResultClient extends FakeCoreClient {
    override async compareWatchlists(
      participants: ParticipantFileInput[],
      options: GroupRequestOptions,
      signal?: AbortSignal,
    ): Promise<GroupWatchlistOutput> {
      const output = await super.compareWatchlists(participants, options, signal);
      const total = 1203;
      const matches = Array.from({ length: total }, (_, index) => ({
        title: `Film ${String(index + 1).padStart(4, '0')}`,
        year: 2000,
        letterboxd_uri: null,
        overlap_count: 2,
        participants: participants.map((participant) => participant.label.trim()),
      }));
      return { ...output, match_count: total, unique_film_count: total, matches };
    }
  }

  it('paginates large result tables, announces page changes, resets on sort, and exports every page', async () => {
    const blobs: Blob[] = [];
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return 'blob:group-export';
      },
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      const { container, rowFileInput, compareButton } = renderPage(new LargeResultClient());
      await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
      await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
      await waitFor(() => {
        expect(compareButton().disabled).toBe(false);
      });
      await fireEvent.click(compareButton());
      await waitFor(() => {
        expect(container.querySelector('table')).not.toBeNull();
      });

      const rows = () => Array.from(container.querySelectorAll('tbody tr'));
      const nav = () => container.querySelector('nav.ps-pagination');
      const pageStatus = () => container.querySelector('.ps-pagination__status');
      const prev = () => byId<HTMLButtonElement>(container, 'results-prev-page');
      const next = () => byId<HTMLButtonElement>(container, 'results-next-page');

      expect(nav()?.getAttribute('aria-label')).toBe('Overlap results pages');
      expect(rows()).toHaveLength(500);
      expect(rows()[0].textContent).toContain('Film 0001');
      expect(container.querySelectorAll('.film-monogram')).toHaveLength(500);
      expect(prev().getAttribute('aria-disabled')).toBe('true');
      expect(next().getAttribute('aria-disabled')).toBeNull();
      expect(pageStatus()?.textContent).toContain('Page 1 of 3 · films 1–500 of 1203');

      next().focus();
      await fireEvent.click(next());
      await waitFor(() => {
        expect(rows()[0].textContent).toContain('Film 0501');
      });
      expect(rows()).toHaveLength(500);
      expect(document.activeElement).toBe(next());
      expect(prev().getAttribute('aria-disabled')).toBeNull();
      expect(pageStatus()?.textContent).toContain('Page 2 of 3 · films 501–1000 of 1203');
      expect(screen.getByRole('status').textContent).toBe(
        'Showing films 501 to 1000 of 1203 (page 2 of 3).',
      );

      await fireEvent.click(next());
      await waitFor(() => {
        expect(rows()).toHaveLength(203);
      });
      expect(rows()[202].textContent).toContain('Film 1203');
      expect(next().getAttribute('aria-disabled')).toBe('true');
      expect(pageStatus()?.textContent).toContain('Page 3 of 3 · films 1001–1203 of 1203');
      expect(screen.getByRole('status').textContent).toBe(
        'Showing films 1001 to 1203 of 1203 (page 3 of 3).',
      );

      await fireEvent.click(next());
      expect(rows()).toHaveLength(203);
      expect(screen.getByRole('status').textContent).toBe(
        'Showing films 1001 to 1203 of 1203 (page 3 of 3).',
      );

      await fireEvent.click(prev());
      await waitFor(() => {
        expect(rows()[0].textContent).toContain('Film 0501');
      });

      const titleButton = container.querySelector<HTMLButtonElement>('thead th button')!;
      await fireEvent.click(titleButton);
      await waitFor(() => {
        expect(container.querySelector('thead th')?.getAttribute('aria-sort')).toBe('ascending');
      });
      expect(rows()).toHaveLength(500);
      expect(rows()[0].textContent).toContain('Film 0001');
      expect(pageStatus()?.textContent).toContain('Page 1 of 3');
      expect(prev().getAttribute('aria-disabled')).toBe('true');
      expect(screen.getByRole('status').textContent).toBe(
        'Page reset. Showing films 1 to 500 of 1203 (page 1 of 3).',
      );

      await fireEvent.click(container.querySelector<HTMLButtonElement>('#export-group-csv')!);
      const exported = (await blobs[0].text()).split('\r\n').filter((line) => line !== '');
      expect(exported).toHaveLength(1204);
      expect(exported[1]).toContain('"Film 0001"');
      expect(exported[1203]).toContain('"Film 1203"');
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

  async function compareAliceBob(
    container: HTMLElement,
    rowFileInput: (id: number) => HTMLInputElement,
    compareButton: () => HTMLButtonElement,
  ) {
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => {
      expect(compareButton().disabled).toBe(false);
    });
    await fireEvent.click(compareButton());
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
  }

  it('shows year filters only in fake mode, filters inclusively, validates inline, and resets', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    await compareAliceBob(container, rowFileInput, compareButton);

    const filters = byId<HTMLDetailsElement>(container, 'filters-section');
    expect(filters.open).toBe(false);
    expect(filters.closest('.results')).not.toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();
    expect(container.querySelector('#genres-trigger')).toBeNull();
    expect(container.querySelector('#metadata-filter-disclosure')).toBeNull();

    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    const reset = () => byId<HTMLButtonElement>(container, 'reset-filters-button');
    expect(rows()).toHaveLength(3);
    expect(reset().disabled).toBe(true);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2003');
    await waitFor(() => {
      expect(rows()).toHaveLength(1);
      expect(rows()[0].textContent).toContain('Charlie Meridian');
    });
    expect(byId<HTMLElement>(container, 'filter-match-count').textContent).toContain(
      '1 of 3 matched film(s) match your filters.',
    );
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        '1 of 3 matched film(s) match your filters.',
      );
    });
    expect(reset().disabled).toBe(false);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2004');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2003');
    await waitFor(() => {
      expect(byId<HTMLElement>(container, 'year-from-error').textContent).toContain(
        'must not be after',
      );
    });
    expect(byId<HTMLInputElement>(container, 'year-from').getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(rows()).toHaveLength(3);
    expect(byId<HTMLElement>(container, 'filter-match-count').textContent).toContain(
      '3 of 3 matched film(s) match your filters.',
    );
    // Reset stays reachable while only invalid input exists, and the stale count
    // announcement from the previous valid edit is cleared.
    expect(reset().disabled).toBe(false);
    expect(screen.getByRole('status').textContent).toBe('');

    await fireEvent.click(reset());
    await waitFor(() => {
      expect(byId<HTMLInputElement>(container, 'year-from').value).toBe('');
      expect(rows()).toHaveLength(3);
    });
    expect(screen.getByRole('status').textContent).toBe('Filters cleared.');

    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2002');
    await waitFor(() => expect(rows()).toHaveLength(1));
    await fireEvent.click(byId<HTMLButtonElement>(container, 'start-over-button'));
    await waitFor(() => expect(container.querySelector('#filters-section')).toBeNull());
    const fileInputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[id^="participant-file-"]'),
    );
    await selectFiles(fileInputs[0], [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(fileInputs[1], [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => expect(compareButton().disabled).toBe(false));
    await fireEvent.click(compareButton());
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull());
    expect(byId<HTMLInputElement>(container, 'year-from').value).toBe('');
    expect(rows()).toHaveLength(3);
  });

  it('supports the known-year toggle, the zero-filter state, and reset from it', async () => {
    const { container, rowFileInput, compareButton } = renderPage();
    const csv =
      'Date,Name,Year,Letterboxd URI\n' +
      '2024-01-01,Bravo Junction,2002,https://boxd.it/bbBB\n' +
      '2024-01-02,No Year Film,,https://boxd.it/nn02\n';
    await selectFiles(rowFileInput(1), [textFile('watchlist-alice.csv', csv)]);
    await selectFiles(rowFileInput(2), [textFile('watchlist-bob.csv', csv)]);
    await waitFor(() => expect(compareButton().disabled).toBe(false));
    await fireEvent.click(compareButton());
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull());
    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    expect(rows()).toHaveLength(2);

    const known = byId<HTMLInputElement>(container, 'require-known-year');
    await fireEvent.click(known);
    await waitFor(() => {
      expect(rows()).toHaveLength(1);
      expect(rows()[0].textContent).toContain('Bravo Junction');
    });
    expect(byId<HTMLElement>(container, 'filter-match-count').textContent).toContain(
      '1 of 2 matched film(s) match your filters.',
    );

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2010');
    await waitFor(() => {
      expect(container.querySelector('#group-zero-filter-state')?.textContent).toContain(
        'No matched films match these filters.',
      );
    });
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('#export-group-csv')).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'No matched films match these filters.',
      );
    });

    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-clear-filters-button'));
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
      expect(container.querySelector('#export-group-csv')).not.toBeNull();
    });
    expect(byId<HTMLInputElement>(container, 'year-from').value).toBe('');
    await waitFor(() => expect(known.checked).toBe(false));
    expect(screen.getByRole('status').textContent).toBe('Filters cleared.');
  });

  it('exports filtered rows in the current sort order and hides export when none match', async () => {
    const blobs: Blob[] = [];
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: (blob: Blob) => {
        blobs.push(blob);
        return 'blob:group-export';
      },
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      const { container, rowFileInput, compareButton } = renderPage();
      await compareAliceBob(container, rowFileInput, compareButton);
      await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2002');
      await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2003');
      await waitFor(() => {
        expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
      });
      await fireEvent.click(byId<HTMLButtonElement>(container, 'export-group-csv'));
      const lines = (await blobs[0].text()).split('\r\n').filter((line) => line !== '');
      expect(lines).toHaveLength(3);
      expect(lines[1]).toContain('"Bravo Junction"');
      expect(lines[2]).toContain('"Charlie Meridian"');
      expect(lines.join('\n')).not.toContain('Delta Orchard');
      expect(screen.getByRole('status').textContent).toBe(
        'Exported 2 film(s) to project-shovel-group-common-films.csv.',
      );

      await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2010');
      await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2010');
      await waitFor(() => {
        expect(container.querySelector('#export-group-csv')).toBeNull();
      });
      expect(blobs).toHaveLength(1);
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

  class MixedYearLargeClient extends FakeCoreClient {
    override async compareWatchlists(
      participants: ParticipantFileInput[],
      options: GroupRequestOptions,
      signal?: AbortSignal,
    ): Promise<GroupWatchlistOutput> {
      const output = await super.compareWatchlists(participants, options, signal);
      const total = 1203;
      const matches = Array.from({ length: total }, (_, index) => ({
        title: `Film ${String(index + 1).padStart(4, '0')}`,
        year: index % 12 === 0 ? 2001 : 2000,
        letterboxd_uri: null,
        overlap_count: 2,
        participants: participants.map((participant) => participant.label.trim()),
      }));
      return { ...output, match_count: total, unique_film_count: total, matches };
    }
  }

  it('composes filter notices with pagination page-reset announcements', async () => {
    const { container, rowFileInput, compareButton } = renderPage(new MixedYearLargeClient());
    await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    await waitFor(() => expect(compareButton().disabled).toBe(false));
    await fireEvent.click(compareButton());
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull());
    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    await fireEvent.click(byId<HTMLButtonElement>(container, 'results-next-page'));
    await waitFor(() => {
      expect(rows()[0].textContent).toContain('Film 0501');
    });

    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2000');
    await waitFor(() => {
      expect(rows()).toHaveLength(500);
      expect(rows()[0].textContent).toContain('Film 0002');
    });
    const expected =
      '1102 of 1203 matched film(s) match your filters. Page reset. Showing films 1 to 500 of 1102 (page 1 of 3).';
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(expected);
    });
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(screen.getByRole('status').textContent).toBe(expected);
  });
});
