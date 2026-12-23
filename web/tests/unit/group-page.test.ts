import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import GroupPage from '../../src/routes/group/GroupPage.svelte';
import { FakeCoreClient } from '../../src/lib/core';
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
});
