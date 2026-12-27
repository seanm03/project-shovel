import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/svelte';
import TmdbKeyPanel from '../../src/lib/components/TmdbKeyPanel.svelte';
import { byId } from './helpers';

const TOKEN = 'test-read-access-token';

describe('TmdbKeyPanel', () => {
  it('renders the documented key panel markup and input attributes without a form', () => {
    const { container } = render(TmdbKeyPanel, {
      props: {
        keyState: 'idle',
        error: null,
        notice: null,
        onSubmit: vi.fn(),
        onClear: vi.fn(),
        onRetry: vi.fn(),
      },
    });
    expect(container.querySelector('form')).toBeNull();
    const panel = byId<HTMLElement>(container, 'tmdb-key-panel');
    expect(panel.getAttribute('aria-labelledby')).toBe('tmdb-key-heading');
    expect(byId<HTMLElement>(container, 'tmdb-key-heading').textContent).toContain('TMDB metadata');
    const input = byId<HTMLInputElement>(container, 'tmdb-key-input');
    expect(input.type).toBe('password');
    expect(input.name).toBe('tmdb-read-access-token');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input.getAttribute('aria-describedby')).toBe('tmdb-key-hint tmdb-key-error');
    expect(input.value).toBe('');
    expect(container.querySelector('label[for="tmdb-key-input"]')?.textContent).toContain(
      'TMDB API Read Access Token',
    );
    const hint = byId<HTMLElement>(container, 'tmdb-key-hint');
    expect(hint.textContent).toContain('API Read Access Token');
    expect(hint.textContent).toContain('v3 API Key');
    const link = hint.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://www.themoviedb.org/settings/api');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link?.textContent).toContain('opens in a new tab');
    const disclosure = byId<HTMLElement>(container, 'tmdb-key-disclosure');
    const disclosureText = (disclosure.textContent ?? '').replace(/\s+/g, ' ');
    expect(disclosureText).toContain('memory only');
    expect(disclosureText).toContain('Authorization header');
    expect(disclosureText).toContain('XSS');
    expect(disclosureText).toContain('250');
    expect(disclosureText).toContain('Project Shovel does not store or log');
    expect(disclosure.hidden).toBe(true);
    const infoToggle = byId<HTMLButtonElement>(container, 'tmdb-key-info-toggle');
    expect(infoToggle.getAttribute('aria-expanded')).toBe('false');
    expect(infoToggle.getAttribute('aria-controls')).toBe('tmdb-key-disclosure');
    expect(infoToggle.getAttribute('aria-label')).toBe(
      'More information about TMDB token handling',
    );
    expect(byId<HTMLButtonElement>(container, 'tmdb-key-submit').disabled).toBe(true);
    expect(container.querySelector('#tmdb-key-clear')).toBeNull();
    expect(container.querySelector('#tmdb-key-retry')).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('reveals the token-handling disclosure from the more information toggle', async () => {
    const { container } = render(TmdbKeyPanel, {
      props: {
        keyState: 'idle',
        error: null,
        notice: null,
        onSubmit: vi.fn(),
        onClear: vi.fn(),
        onRetry: vi.fn(),
      },
    });
    const input = byId<HTMLInputElement>(container, 'tmdb-key-input');
    const toggle = byId<HTMLButtonElement>(container, 'tmdb-key-info-toggle');
    const disclosure = byId<HTMLElement>(container, 'tmdb-key-disclosure');

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.hidden).toBe(true);
    expect(input.getAttribute('aria-describedby')).toBe('tmdb-key-hint tmdb-key-error');

    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(disclosure.hidden).toBe(false);
    expect(input.getAttribute('aria-describedby')).toBe(
      'tmdb-key-hint tmdb-key-disclosure tmdb-key-error',
    );

    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure.hidden).toBe(true);
    expect(input.getAttribute('aria-describedby')).toBe('tmdb-key-hint tmdb-key-error');
  });

  it('clears the draft immediately, submits via click or Enter, and never renders the token', async () => {
    const onSubmit = vi.fn();
    const { container } = render(TmdbKeyPanel, {
      props: {
        keyState: 'idle',
        error: null,
        notice: null,
        onSubmit,
        onClear: vi.fn(),
        onRetry: vi.fn(),
      },
    });
    const input = byId<HTMLInputElement>(container, 'tmdb-key-input');
    const submit = byId<HTMLButtonElement>(container, 'tmdb-key-submit');
    await fireEvent.input(input, { target: { value: ` ${TOKEN} ` } });
    expect(submit.disabled).toBe(false);
    await fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith(` ${TOKEN} `);
    expect(input.value).toBe('');
    expect(container.textContent).not.toContain(TOKEN);

    await fireEvent.input(input, { target: { value: TOKEN } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenLastCalledWith(TOKEN);
    expect(input.value).toBe('');

    await fireEvent.input(input, { target: { value: '   ' } });
    expect(submit.disabled).toBe(true);
  });

  it('clears a typed replacement draft when Clear key is clicked', async () => {
    const onClear = vi.fn();
    const { container } = render(TmdbKeyPanel, {
      props: {
        keyState: 'active',
        error: null,
        notice: null,
        onSubmit: vi.fn(),
        onClear,
        onRetry: vi.fn(),
      },
    });
    const input = byId<HTMLInputElement>(container, 'tmdb-key-input');
    await fireEvent.input(input, { target: { value: TOKEN } });
    expect(input.value).toBe(TOKEN);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-clear'));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('');
    expect(container.textContent).not.toContain(TOKEN);
  });

  it('marks the key input invalid only when an error is present', () => {
    const baseProps = {
      keyState: 'idle' as const,
      notice: null,
      onSubmit: vi.fn(),
      onClear: vi.fn(),
      onRetry: vi.fn(),
    };
    const valid = render(TmdbKeyPanel, { props: { ...baseProps, error: null } });
    expect(
      byId<HTMLInputElement>(valid.container, 'tmdb-key-input').getAttribute('aria-invalid'),
    ).toBeNull();
    valid.unmount();

    const invalid = render(TmdbKeyPanel, {
      props: { ...baseProps, error: 'TMDB rejected this token.' },
    });
    expect(
      byId<HTMLInputElement>(invalid.container, 'tmdb-key-input').getAttribute('aria-invalid'),
    ).toBe('true');
  });

  it('renders the group variant disclosure without Random Picker filter wording', () => {
    const { container } = render(TmdbKeyPanel, {
      props: {
        keyState: 'idle',
        variant: 'group',
        maxFilms: 100,
        error: null,
        notice: null,
        onSubmit: vi.fn(),
        onClear: vi.fn(),
        onRetry: vi.fn(),
      },
    });
    const hint = byId<HTMLElement>(container, 'tmdb-key-hint').textContent ?? '';
    expect(hint).toContain('shared films');
    expect(hint).not.toContain('Runtime/Genres');
    const disclosure = byId<HTMLElement>(container, 'tmdb-key-disclosure').textContent ?? '';
    const normalized = disclosure.replace(/\s+/g, ' ');
    expect(normalized).toContain('up to 100 matched shared films');
    expect(normalized).toContain('memory only');
    expect(normalized).toContain('Authorization header');
    expect(normalized).toContain('XSS');
    expect(normalized).toContain('watchlist CSV files stay in your browser');
    expect(normalized).not.toContain('1–10 picks');
  });

  it('shows clear/retry controls and error/notice states by key state', async () => {
    const onClear = vi.fn();
    const onRetry = vi.fn();
    const props = {
      error: 'TMDB rejected this token.',
      notice: 'TMDB could not be reached to verify the token.',
      onSubmit: vi.fn(),
      onClear,
      onRetry,
    };
    const view = render(TmdbKeyPanel, { props: { ...props, keyState: 'transient' } });
    expect(view.container.querySelector('#tmdb-key-clear')).not.toBeNull();
    expect(view.container.querySelector('#tmdb-key-retry')).not.toBeNull();
    const error = byId<HTMLElement>(view.container, 'tmdb-key-error');
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('TMDB rejected this token.');
    expect(byId<HTMLElement>(view.container, 'tmdb-key-notice').textContent).toContain(
      'could not be reached',
    );
    await fireEvent.click(byId<HTMLButtonElement>(view.container, 'tmdb-key-clear'));
    await fireEvent.click(byId<HTMLButtonElement>(view.container, 'tmdb-key-retry'));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    view.unmount();

    const validating = render(TmdbKeyPanel, { props: { ...props, keyState: 'validating' } });
    const submit = byId<HTMLButtonElement>(validating.container, 'tmdb-key-submit');
    const input = byId<HTMLInputElement>(validating.container, 'tmdb-key-input');
    await fireEvent.input(input, { target: { value: TOKEN } });
    expect(submit.disabled).toBe(true);
    expect(validating.container.querySelector('#tmdb-key-clear')).not.toBeNull();
    expect(validating.container.querySelector('#tmdb-key-retry')).toBeNull();
    expect(validating.container.textContent).toContain('Validating TMDB token');
    validating.unmount();

    const active = render(TmdbKeyPanel, { props: { ...props, keyState: 'active' } });
    expect(active.container.querySelector('#tmdb-key-clear')).not.toBeNull();
    expect(active.container.querySelector('#tmdb-key-retry')).toBeNull();
    expect(active.container.textContent).toContain('TMDB token is active for this page session.');
  });
});
