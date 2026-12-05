// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1185: no "Updated to" toast on a first visit (nothing stored); a returning user on a new version still gets it.

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { WhatsNewToast } from './WhatsNewToast';

const KEY = 'taxonomy-editor-last-seen-version';
(globalThis as { __APP_VERSION__?: string }).__APP_VERSION__ = '9.9.9';

beforeEach(() => localStorage.clear());

describe('WhatsNewToast', () => {
  it('shows nothing on a first visit, and records the version so the next visit is not "first"', () => {
    const { container } = render(<WhatsNewToast onOpenChangelog={() => {}} />);
    expect(container.innerHTML).toBe('');
    expect(localStorage.getItem(KEY)).toBe('9.9.9');
  });

  it('shows the toast to a returning user on a new version', () => {
    localStorage.setItem(KEY, '9.9.8');
    render(<WhatsNewToast onOpenChangelog={() => {}} />);
    expect(screen.getByRole('status').textContent).toContain('v9.9.9');
  });

  it('shows nothing to a returning user on the same version', () => {
    localStorage.setItem(KEY, '9.9.9');
    const { container } = render(<WhatsNewToast onOpenChangelog={() => {}} />);
    expect(container.innerHTML).toBe('');
  });
});
