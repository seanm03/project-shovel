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
    const remember = byId<HTMLInputElement>(container, 'tmdb-key-remember');
    expect(remember.type).toBe('checkbox');
    expect(remember.checked).toBe(false);
    expect(remember.disabled).toBe(false);
    expect(remember.getAttribute('aria-describedby')).toBe('tmdb-key-remember-hint');
    expect(container.querySelector('label[for="tmdb-key-remember"]')?.textContent).toContain(
      'Remember this token on this device',
    );
    expect(byId<HTMLElement>(container, 'tmdb-key-remember-hint').textContent).toContain('6 months');
    expect(container.querySelector('#tmdb-key-remember-notice')).toBeNull();
    expect(container.querySelector('#tmdb-key-request-count')).toBeNull();
    expect(container.querySelector('#tmdb-key-request-warning')).toBeNull();
    const disclosure = byId<HTMLElement>(container, 'tmdb-key-disclosure');
    const disclosureText = (disclosure.textContent ?? '').replace(/\s+/g, ' ');
    expect(disclosureText).toContain("stays in this page's memory");
    expect(disclosureText).toContain('Remember this token on this device');
    expect(disclosureText).toContain('6 months');
    expect(disclosureText).toContain('Authorization header');
    expect(disclosureText).toContain('XSS');
    expect(disclosureText).toContain('at most 400 unchecked candidates');
    expect(disclosureText).toContain('about 1,200 TMDB requests');
    expect(disclosureText).not.toContain('up to 250');
    expect(disclosureText).toContain('counts TMDB requests');
    expect(disclosureText).toContain('saved in this browser for up to 6 months per watchlist');
    expect(disclosureText).toContain('does not log these requests');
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

  it('shows the clear-key saved-metadata option only when requested and reports toggles', async () => {
    const onClearSavedMetadataChange = vi.fn();
    const { container, rerender } = render(TmdbKeyPanel, {
      props: {
        keyState: 'active',
        error: null,
        notice: null,
        onSubmit: vi.fn(),
        onClear: vi.fn(),
        onRetry: vi.fn(),
      },
    });
    expect(container.querySelector('#tmdb-key-clear-metadata')).toBeNull();

    await rerender({
      keyState: 'active',
      error: null,
      notice: null,
      showClearSavedMetadata: true,
      clearSavedMetadata: false,
      onClearSavedMetadataChange,
      onSubmit: vi.fn(),
      onClear: vi.fn(),
      onRetry: vi.fn(),
    });
    const option = byId<HTMLInputElement>(container, 'tmdb-key-clear-metadata');
    expect(option.type).toBe('checkbox');
    expect(option.checked).toBe(false);
    expect(container.querySelector('label[for="tmdb-key-clear-metadata"]')?.textContent).toContain(
      'Also clear saved watchlist metadata when I choose Clear key',
    );
    await fireEvent.click(option);
    expect(onClearSavedMetadataChange).toHaveBeenCalledWith(true);

    await rerender({
      keyState: 'idle',
      error: null,
      notice: null,
      showClearSavedMetadata: true,
      clearSavedMetadata: true,
      onClearSavedMetadataChange,
      onSubmit: vi.fn(),
      onClear: vi.fn(),
      onRetry: vi.fn(),
    });
    expect(container.querySelector('#tmdb-key-clear-metadata')).toBeNull();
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
    expect(normalized).toContain("stays in this page's memory");
    expect(normalized).toContain('Authorization header');
    expect(normalized).toContain('XSS');
    expect(normalized).toContain('watchlist CSV files stay in your browser');
    expect(normalized).toContain('does not log these requests or store their contents');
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

  it('opts in to remembering and shows the saved-until hint and request count', async () => {
    const onRemember = vi.fn();
    const savedUntil = Date.UTC(2027, 5, 27, 12, 0, 0);
    const { container, unmount } = render(TmdbKeyPanel, {
      props: {
        keyState: 'idle',
        remember: false,
        rememberedUntil: null,
        requestCount: 3,
        requestWarning: null,
        error: null,
        notice: null,
        onSubmit: vi.fn(),
        onClear: vi.fn(),
        onRetry: vi.fn(),
        onRemember,
      },
    });
    const remember = byId<HTMLInputElement>(container, 'tmdb-key-remember');
    expect(remember.checked).toBe(false);
    await fireEvent.click(remember);
    expect(onRemember).toHaveBeenLastCalledWith(true);
    expect(byId<HTMLElement>(container, 'tmdb-key-request-count').textContent).toContain(
      'TMDB requests made with this token: 3.',
    );
    expect(container.querySelector('#tmdb-key-request-warning')).toBeNull();
    unmount();

    const saved = render(TmdbKeyPanel, {
      props: {
        keyState: 'active',
        remember: true,
        rememberedUntil: savedUntil,
        requestCount: 4,
        requestWarning: 'High request rate: 30 TMDB requests in the last second.',
        rememberNotice: 'TMDB token accepted, but it could not be saved in this browser.',
        error: null,
        notice: null,
        onSubmit: vi.fn(),
        onClear: vi.fn(),
        onRetry: vi.fn(),
        onRemember,
      },
    });
    const checked = byId<HTMLInputElement>(saved.container, 'tmdb-key-remember');
    expect(checked.checked).toBe(true);
    expect(checked.disabled).toBe(false);
    expect(byId<HTMLElement>(saved.container, 'tmdb-key-remember-hint').textContent).toContain(
      'Saved in this browser until 2027-06-27.',
    );
    await fireEvent.click(checked);
    expect(onRemember).toHaveBeenLastCalledWith(false);
    const warning = byId<HTMLElement>(saved.container, 'tmdb-key-request-warning');
    expect(warning.getAttribute('role')).toBe('note');
    expect(warning.textContent).toContain('High request rate');
    expect(byId<HTMLElement>(saved.container, 'tmdb-key-remember-notice').textContent).toContain(
      'could not be saved',
    );
    expect(byId<HTMLElement>(saved.container, 'tmdb-key-request-count').textContent).toContain('4');
  });

  it('disables remember changes while validating or when an active token was not remembered', () => {
    const props = {
      error: null,
      notice: null,
      onSubmit: vi.fn(),
      onClear: vi.fn(),
      onRetry: vi.fn(),
    };
    const validating = render(TmdbKeyPanel, {
      props: { ...props, keyState: 'validating', remember: true },
    });
    expect(byId<HTMLInputElement>(validating.container, 'tmdb-key-remember').disabled).toBe(true);
    validating.unmount();

    const active = render(TmdbKeyPanel, {
      props: { ...props, keyState: 'active', remember: false, rememberedUntil: null },
    });
    expect(byId<HTMLInputElement>(active.container, 'tmdb-key-remember').disabled).toBe(true);
  });
});
