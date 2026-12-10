// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (docs/ux/debate-round2-breadcrumb-outline.md §2): the trailing icons' own behaviour: the toast that confirms a copy, the copy-the-address button, the
// new-window icon's three modes, and the stylesheet pin for the sizes (jsdom has no layout).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AddressShareButton, NewWindowIcon } from './PlaceIcons';
import { LocationBarShareButton } from './LocationBarShareButton';
import { registerShareProvider, __resetShareProvidersForTest } from '../../navigation/shareProvider';
import { subscribeNavNotice, __resetNavNoticeForTest } from '../../navigation/navNotice';
import type { PlaceInfo } from '../../navigation/types';

const clipboard = vi.fn();
vi.mock('@bridge', () => ({ isElectronMode: () => false, api: { clipboardWriteText: (t: string) => clipboard(t) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const lib: PlaceInfo = { tool: 'conflicts', placeKey: 'conflicts:none', path: '/conflicts', label: 'Conflicts', crumbs: [] };
const toasts: string[] = [];
let off = () => {};

beforeEach(() => {
  __resetShareProvidersForTest();
  __resetNavNoticeForTest();
  clipboard.mockReset().mockResolvedValue(undefined);
  toasts.length = 0;
  off();
  off = subscribeNavNotice(n => toasts.push(n.text));
});

describe('the toast confirms a copy (the tooltip no longer flips to Copied!)', () => {
  const place: PlaceInfo = { tool: 'opeds', placeKey: 'opeds:s1', path: '/opeds/s1', label: 'Op-ed', crumbs: [] };

  it('an already shared item: Link copied', async () => {
    registerShareProvider('opeds', () => ({ label: 'Copy public link', needsConfirm: true, contentLabel: 'op-ed', current: () => Promise.resolve('https://x/s'), create: () => Promise.resolve('https://x/s') }));
    render(<LocationBarShareButton place={place} />);
    const button = await screen.findByRole('button', { name: 'Copy public link' });
    await userEvent.click(button);
    expect(toasts).toEqual(['Link copied']);
    expect(button).toHaveAttribute('title', 'Copy public link');
  });

  it('a link created by this click: Link created and copied', async () => {
    registerShareProvider('opeds', () => ({ label: 'Copy public link', needsConfirm: false, current: () => Promise.resolve(null), create: () => Promise.resolve('https://x/new') }));
    render(<LocationBarShareButton place={place} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Copy public link' }));
    expect(toasts).toEqual(['Link created and copied']);
  });
});

describe('AddressShareButton', () => {
  it('copies origin + path, toasts, and keeps the fallback field when the clipboard fails', async () => {
    render(<AddressShareButton place={lib} label="Copy a link to this list" />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy a link to this list' }));
    expect(clipboard).toHaveBeenCalledWith(`${window.location.origin}/conflicts`);
    expect(toasts).toEqual(['Link copied']);

    clipboard.mockRejectedValue(new Error('denied'));
    await userEvent.click(screen.getByRole('button', { name: 'Copy a link to this list' }));
    expect(screen.getByLabelText('Page address')).toHaveValue(`${window.location.origin}/conflicts`);
  });
});

describe('NewWindowIcon', () => {
  it('an address action opens the current address in a new tab', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<NewWindowIcon place={lib} action={{ kind: 'address' }} desktop={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open in new tab' }));
    expect(open).toHaveBeenCalledWith(`${window.location.origin}/conflicts`, '_blank', 'noopener');
    open.mockRestore();
  });

  it('a disabled action says why, toasts it on activation, and a hidden one renders nothing', async () => {
    const { container, rerender } = render(<NewWindowIcon place={lib} action={{ kind: 'disabled', reason: 'This page opens in the main window.' }} desktop />);
    const button = screen.getByRole('button', { name: 'Open in new window' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('title', 'This page opens in the main window.');
    await userEvent.click(button);
    expect(toasts).toEqual(['This page opens in the main window.']);
    rerender(<NewWindowIcon place={lib} action={{ kind: 'hidden' }} desktop />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the sizes (stylesheet pin)', () => {
  const css = readFileSync(resolve(__dirname, 'PlaceIcons.css'), 'utf8');
  it('32 px at desktop, 44 px under 640 px, 8 px apart, a 24 px hit area at least', () => {
    expect(css).toMatch(/\.nav-locbar-place-icon\s*\{[^}]*width:\s*2rem;[^}]*height:\s*2rem;[^}]*min-width:\s*24px;[^}]*min-height:\s*24px;/);
    expect(css).toMatch(/@media \(max-width: 639px\)\s*\{\s*\.nav-locbar-place-icon\s*\{\s*width:\s*2\.75rem;\s*height:\s*2\.75rem;/);
    expect(css).toMatch(/\.nav-locbar-trailing\s*\{[^}]*gap:\s*8px;/);
  });
});
