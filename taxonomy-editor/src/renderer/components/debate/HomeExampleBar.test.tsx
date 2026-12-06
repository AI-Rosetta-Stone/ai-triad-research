// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1192 (Design t/1192#2 item 6): the 'You are viewing an example' bar shows, for whichever debate was opened from Home (t/1382: no fixed id), only when the reader
// came from the Home link (this tab's click, or ?from=home in the URL); the button goes to Ask a Question; it dismisses per session.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { HomeExampleBar } from './HomeExampleBar';
import { usePreferencesStore } from '../../store/preferencesStore';
import { markOpenedFromHome, clearOpenedFromHome } from '../homeReplay';

beforeEach(() => { sessionStorage.clear(); clearOpenedFromHome(); usePreferencesStore.setState({ viewMode: 'advanced' }); });

describe('HomeExampleBar (t/1192)', () => {
  it('shows on the featured debate when the URL carries from=home, with its text and button', () => {
    const onAsk = vi.fn();
    render(<HomeExampleBar search="?community=1&from=home" onAsk={onAsk} />);
    expect(screen.getByRole('note').textContent).toContain('You are viewing an example. Now ask your own question.');
    fireEvent.click(screen.getByRole('button', { name: 'Ask a question' }));
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it('shows after an in-app click on the Home link even though the URL no longer carries the flag', () => {
    markOpenedFromHome();
    render(<HomeExampleBar search="?community=1" onAsk={vi.fn()} />);
    expect(screen.getByRole('note')).toBeInTheDocument();
  });

  it('does not show for a reader who opened it from the library (no flag)', () => {
    const { container } = render(<HomeExampleBar search="?community=1" onAsk={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('dismisses for the session: gone now, and gone on the next mount', () => {
    const { unmount, container } = render(<HomeExampleBar search="?from=home" onAsk={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss example notice' }));
    expect(container.innerHTML).toBe('');
    unmount();
    const again = render(<HomeExampleBar search="?from=home" onAsk={vi.fn()} />);
    expect(again.container.innerHTML).toBe('');
  });
});

describe('HomeExampleBar in Simple view (t/1283, D-20)', () => {
  it('says only that it is an example: no ask line and no Ask button, dismiss kept', () => {
    usePreferencesStore.setState({ viewMode: 'simple' });
    render(<HomeExampleBar search="?community=1&from=home" onAsk={vi.fn()} />);
    expect(screen.getByRole('note').textContent).toContain('You are viewing an example. Try another debate, or open Chat, Op-Ed Studies or the Taxonomy.');
    expect(screen.getByRole('note').textContent).not.toContain('ask your own question');
    expect(screen.queryByRole('button', { name: 'Ask a question' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss example notice' })).toBeInTheDocument();
  });
});
