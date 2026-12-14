// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const openExternal = vi.fn().mockResolvedValue(undefined);
vi.mock('@bridge', () => ({ api: { openExternal: (url: string) => openExternal(url) } }));
const { recorderRecord } = vi.hoisted(() => ({ recorderRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: recorderRecord }) }));
import { TheoryLink, DocLink, buildDocUrl, humanizeDocName, type TheoryLinkProps } from './TheoryLink';

const BASE = 'https://github.com/AI-Rosetta-Stone/ai-triad-research/blob/main';
const URL = `${BASE}/docs/debate-system-overview.md`;

describe('buildDocUrl', () => {
  it('builds a jpsnover blob URL from a repo-relative path', () => {
    expect(buildDocUrl('docs/x.md')).toBe(`${BASE}/docs/x.md`);
  });
  it('appends the anchor with a # when provided', () => {
    expect(buildDocUrl('docs/x.md', 'sec-1')).toBe(`${BASE}/docs/x.md#sec-1`);
  });
});

describe('humanizeDocName', () => {
  it('Title-Cases the filename stem, dropping path, .md, and anchor', () => {
    expect(humanizeDocName('docs/debate-system-overview.md')).toBe('Debate System Overview');
    expect(humanizeDocName(`${BASE}/docs/reading-the-argument-network.md`)).toBe('Reading The Argument Network');
    expect(humanizeDocName('docs/scope_enforcement.md#anchor')).toBe('Scope Enforcement');
  });
});

describe('TheoryLink', () => {
  beforeEach(() => { openExternal.mockClear(); recorderRecord.mockClear(); });

  it('DocLink is an alias of TheoryLink', () => {
    expect(DocLink).toBe(TheoryLink);
  });

  // ── the accessible name (t/2153, spec section 4): visible label, then where it goes and that it leaves the app ──
  it('is a link whose accessible name is the label plus where it goes (voice control and Label-in-Name both hold)', () => {
    render(<TheoryLink url={URL} text="Debate system overview" />);
    const link = screen.getByRole('link', { name: 'Debate system overview, opens on GitHub in your browser' });
    expect(link).toHaveAttribute('data-theory-link');
    expect(link).toHaveAttribute('title', 'Opens on GitHub in your browser');
    expect(link.textContent).toContain('Debate system overview');          // the visible label is real text, not an aria-label
    expect(link).not.toHaveAttribute('aria-label');
  });

  it('the arrow is decorative: aria-hidden, so it is not read', () => {
    render(<TheoryLink url={URL} text="Overview" />);
    const arrow = screen.getByRole('link').querySelector('.theory-link-arrow');
    expect(arrow).toHaveAttribute('aria-hidden', 'true');
    expect(arrow?.textContent).toBe('\u2197');
  });

  it('two links to different docs have different names', () => {
    render(<><TheoryLink docPath="docs/a.md" text="About conflicts" /><TheoryLink docPath="docs/b.md" text="About cruxes" /></>);
    expect(screen.getByRole('link', { name: /^About conflicts/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /^About cruxes/ })).toBeTruthy();
  });

  // ── behaviour: opens through the bridge ──
  it('opens the url externally on click (via bridge) and does not let the webview follow the href', async () => {
    const user = userEvent.setup();
    render(<TheoryLink url={URL} text="Help" />);
    const link = screen.getByRole('link', { name: /^Help/ });
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);                                   // preventDefault was called
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(URL);
    await user.click(link);
    expect(openExternal).toHaveBeenCalledTimes(2);
  });

  it('activates on Enter (a native link)', async () => {
    const user = userEvent.setup();
    render(<TheoryLink url={URL} text="Help" />);
    screen.getByRole('link', { name: /^Help/ }).focus();
    await user.keyboard('{Enter}');
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(URL);
  });

  it('a middle click goes through the bridge too, not the webview', () => {
    render(<TheoryLink url={URL} text="Help" />);
    fireEvent(screen.getByRole('link', { name: /^Help/ }), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(URL);
  });

  // ── docPath form ──
  it('builds the URL from docPath (+anchor) and opens it on click', async () => {
    const user = userEvent.setup();
    render(<TheoryLink docPath="docs/scope-enforcement.md" anchor="draft-scope-check" text="Draft scope check" />);
    await user.click(screen.getByRole('link', { name: /^Draft scope check/ }));
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(`${BASE}/docs/scope-enforcement.md#draft-scope-check`);
  });

  it('opens safely if the webview follows the href (middle or ctrl click on the web build): noopener noreferrer', () => {
    render(<TheoryLink url={URL} text="Help" />);
    expect(screen.getByRole('link', { name: /^Help/ })).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('the href is the doc URL, so the link can be copied or opened in a new tab on the web', () => {
    render(<TheoryLink docPath="docs/scope-enforcement.md" text="Scope" />);
    expect(screen.getByRole('link', { name: /^Scope/ })).toHaveAttribute('href', `${BASE}/docs/scope-enforcement.md`);
  });

  it('logs a failed open as a system.error and does not throw', async () => {
    openExternal.mockRejectedValueOnce(new Error('blocked'));
    const user = userEvent.setup();
    render(<TheoryLink url={URL} text="Help" />);
    await user.click(screen.getByRole('link', { name: /^Help/ }));
    await Promise.resolve();
    expect(recorderRecord).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'theory-link', message: 'Failed to open doc link externally' }));
  });

  // ── look ──
  it('appends className to the base class (never replaces it)', () => {
    render(<TheoryLink url={URL} text="H" className="inline-heading" />);
    const link = screen.getByRole('link', { name: /^H/ });
    expect(link.className).toContain('theory-link');
    expect(link.className).toContain('inline-heading');
  });

  it('compact adds the compact class; the default does not', () => {
    const { rerender } = render(<TheoryLink url={URL} text="H" />);
    expect(screen.getByRole('link').className).not.toContain('theory-link-compact');
    rerender(<TheoryLink url={URL} text="H" compact />);
    expect(screen.getByRole('link').className).toContain('theory-link-compact');
  });

  // ── the label is required (t/2153): a blank link is a defect ──
  it.each(['', '   '])('logs a system.error and renders nothing when the label is %j', (text) => {
    const { container } = render(<TheoryLink url={URL} text={text} />);
    expect(container).toBeEmptyDOMElement();
    expect(recorderRecord).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'theory-link', message: 'TheoryLink requires a non-empty `text` label' }));
  });

  it('logs a system.error and renders nothing when the label is missing altogether (JS caller)', () => {
    const { container } = render(<TheoryLink {...({ url: URL } as unknown as TheoryLinkProps)} />);
    expect(container).toBeEmptyDOMElement();
    expect(recorderRecord).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'theory-link' }));
  });

  // ── runtime guard (t/2410 blocker): exactly one of url/docPath ──
  it('records a system.error and renders nothing when NEITHER url nor docPath is given', () => {
    const { container } = render(<TheoryLink {...({ text: 'X' } as unknown as TheoryLinkProps)} />);
    expect(container).toBeEmptyDOMElement();
    expect(recorderRecord).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'theory-link' }));
  });

  it('records a system.error and renders nothing when BOTH url and docPath are given', () => {
    const { container } = render(<TheoryLink {...({ url: URL, docPath: 'docs/x.md', text: 'X' } as unknown as TheoryLinkProps)} />);
    expect(container).toBeEmptyDOMElement();
    expect(recorderRecord).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'theory-link' }));
  });

  // ── Simple view (t/2151 reverses the t/2867 gate): the link shows in both views, the component reads no view mode ──
  it('shows in Simple view too: the component has no view-mode logic', async () => {
    const src = (await import('./TheoryLink?raw')).default as string;
    expect(src).not.toMatch(/viewMode|preferencesStore/);
    render(<TheoryLink url={URL} text="Help" />);
    expect(screen.getByRole('link', { name: /^Help/ })).toBeTruthy();
  });
});
