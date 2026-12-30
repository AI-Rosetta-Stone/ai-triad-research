// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1764 (Design): below ~1100px of content width the table's three hover buttons collapse into the phone list's ... menu (always visible);
// at and above it they stay (#6520). The switch decision is a pure function; the page measures its own pane (not the window).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { LibraryListPage } from './LibraryListPage';
import type { LibraryListPageConfig } from './LibraryListPage.types';
import { COMPACT_ACTIONS_BELOW_PX, COMPACT_ACTIONS_COL_WIDTH, isCompactActionsWidth } from './libraryCompactActions';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
let mockAuth: { anonymous?: boolean } | null = { anonymous: false };
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => mockAuth }));
let mockIsAdmin = false;
vi.mock('../../hooks/useIsAdmin', () => ({ useIsAdmin: () => mockIsAdmin }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('../../navigation/openInWindow', () => ({ canOpenInNewWindow: () => true, openPlaceInNewWindow: vi.fn() }));

interface Row { id: string; title: string; date: string }
const MY: Row[] = [{ id: 'a', title: 'First', date: '2026-03-01' }, { id: 'b', title: 'Second', date: '2026-02-01' }];

function cfg(over: Partial<LibraryListPageConfig<Row, Row>> = {}): LibraryListPageConfig<Row, Row> {
  return {
    title: 'Op-Ed Studies', newLabel: '+ New', onNew: vi.fn(), showEdit: false, anonymousHasMyContent: true, titleHeader: 'Title',
    columns: [{ key: 'date', header: 'Date', width: '110px', sortable: true, compare: () => 0, render: (r: Row) => r.date }],
    getTitle: (r: Row) => r.title, secondaryLine: () => null,
    searchPlaceholderMy: 'Search…', searchPlaceholderCommunity: 'Search community…',
    filter: (rows) => rows as Row[], exportFormats: [{ key: 'markdown', label: 'Markdown' }],
    onExportMy: vi.fn(), onExportCommunity: vi.fn(), onShare: vi.fn().mockResolvedValue(undefined), onCopy: vi.fn(),
    submitToCommunity: true, itemPlace: (r: Row) => ({ kind: 'oped', id: r.id }) as never,
    ...over,
  } as LibraryListPageConfig<Row, Row>;
}

// jsdom has no layout: the pane's width is set by hand and a ResizeObserver stub lets a test resize it.
let paneWidth = 0;
let notify: (() => void) | null = null;
const observe = vi.fn();
const disconnect = vi.fn();
beforeEach(() => {
  mockAuth = { anonymous: false };
  mockIsAdmin = false;
  paneWidth = 0;
  notify = null;
  observe.mockReset();
  disconnect.mockReset();
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).dataset.testid === 'pane' ? paneWidth : 0; } });
  vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { notify = cb; } observe(el: Element) { observe(el); } disconnect() { disconnect(); } });
});
afterEach(() => { vi.unstubAllGlobals(); delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth; });

function page(width: number, over: Partial<LibraryListPageConfig<Row, Row>> = {}) {
  paneWidth = width;
  return render(
    <div data-testid="pane">
      <LibraryListPage config={cfg(over)} myRows={MY} myLoading={false} communityRows={[]} communityLoading={false} onOpenMy={vi.fn()} onOpenCommunity={vi.fn()} />
    </div>,
  );
}
const gridCols = () => (document.querySelector('.lib-grid') as HTMLElement).style.getPropertyValue('--lib-cols');

describe('isCompactActionsWidth (t/1764)', () => {
  it('is true strictly below the threshold, false at and above it, and false when not measured', () => {
    expect(COMPACT_ACTIONS_BELOW_PX).toBe(1100);
    expect(isCompactActionsWidth(1099)).toBe(true);
    expect(isCompactActionsWidth(800)).toBe(true);
    expect(isCompactActionsWidth(1100)).toBe(false);
    expect(isCompactActionsWidth(1600)).toBe(false);
    expect(isCompactActionsWidth(0)).toBe(false); // no layout (jsdom, display:none): keep the buttons
    expect(isCompactActionsWidth(-1)).toBe(false);
  });
});

describe('library table row actions by pane width (t/1764)', () => {
  it('at 1100 and above the three buttons stay, with the #6520 column', () => {
    page(1100);
    expect(screen.getAllByRole('button', { name: 'Submit to Community' }).length).toBe(2);
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    expect(gridCols()).toContain('minmax(150px, max-content)');
  });

  it('below 1100 each row shows the ... menu instead, always visible, and the column is sized to it', () => {
    page(900);
    expect(screen.queryByRole('button', { name: 'Submit to Community' })).toBeNull();
    const menus = screen.getAllByRole('button', { name: /^Actions for / });
    expect(menus.map(m => m.getAttribute('aria-label'))).toEqual(['Actions for First', 'Actions for Second']);
    expect(document.querySelector('.lib-actions')).toBeNull(); // the hover-only wrapper is gone: the menu button is not opacity 0
    expect(gridCols().endsWith(COMPACT_ACTIONS_COL_WIDTH)).toBe(true);
  });

  it('collapsed, the table no longer carries the 820px minimum or the clipping wrapper (the menu button must not sit off a sideways-scrolling edge)', () => {
    page(900);
    expect(document.querySelector('.lib-grid')!.classList.contains('lib-grid--compact')).toBe(true);
    expect(document.querySelector('.lib-table-wrap')!.classList.contains('lib-table-wrap--compact')).toBe(true);
  });

  it('at 1100 and above the table keeps its 820px minimum and wrapper as before', () => {
    page(1100);
    expect(document.querySelector('.lib-grid')!.classList.contains('lib-grid--compact')).toBe(false);
    expect(document.querySelector('.lib-table-wrap')!.classList.contains('lib-table-wrap--compact')).toBe(false);
  });

  it('the compact CSS drops the minimum width and the overflow clip', () => {
    const css = readFileSync(resolve(__dirname, 'LibraryListPage.css'), 'utf8');
    expect(/\.lib-grid--compact\s*\{\s*min-width:\s*0;\s*\}/.test(css)).toBe(true);
    expect(/\.lib-table-wrap--compact\s*\{\s*overflow:\s*visible;\s*\}/.test(css)).toBe(true);
  });

  it('the menu holds the same items: Open in new tab (website), Export, Submit to Community', () => {
    page(900);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for First' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Open in new tab' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: 'Export' })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: /Submit to Community/ })).toBeTruthy();
  });

  it('Submit to Community in the menu still asks first, and submits that row on confirm', async () => {
    const onShare = vi.fn().mockResolvedValue(undefined);
    page(900, { onShare });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Second' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Submit to Community/ }));
    expect(screen.getByRole('dialog', { name: 'Submit to the community?' })).toBeTruthy();
    expect(onShare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByText('Submitted for review');
    expect(onShare.mock.calls[0][0]).toMatchObject({ id: 'b' });
  });

  it('for a guest the menu item stays aria-disabled with the sign-in hint, and never submits', () => {
    mockAuth = { anonymous: true };
    const onShare = vi.fn();
    page(900, { onShare });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for First' }));
    const item = screen.getByRole('menuitem', { name: /Submit to Community/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onShare).not.toHaveBeenCalled();
  });

  it('follows the pane when it is resized across the threshold', () => {
    page(1400);
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    paneWidth = 1000;
    act(() => { notify?.(); });
    expect(screen.getAllByRole('button', { name: /^Actions for / }).length).toBe(2);
    paneWidth = 1200;
    act(() => { notify?.(); });
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Submit to Community' }).length).toBe(2);
  });

  it('a page whose pane has no measured width (no layout) keeps the buttons', () => {
    page(0);
    expect(screen.getAllByRole('button', { name: 'Submit to Community' }).length).toBe(2);
  });
});

describe('observing the pane, and admin actions in the collapsed cell (t/1764)', () => {
  it('observes the pane (the page root’s parent, not the window or the root) and disconnects on unmount', () => {
    const { unmount } = page(900);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(observe.mock.calls[0][0]).toBe(screen.getByTestId('pane'));
    expect(disconnect).not.toHaveBeenCalled();
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('below 1100 an admin on the Community tab still gets the row rename and remove actions beside the ... menu', () => {
    mockIsAdmin = true;
    paneWidth = 900;
    const community: Row[] = [{ id: 'c1', title: 'Shared piece', date: '2026-01-05' }];
    render(
      <div data-testid="pane">
        <LibraryListPage
          config={cfg({ adminRename: vi.fn(), setRenamingId: vi.fn(), adminDelete: vi.fn().mockResolvedValue(undefined), showCopy: () => true })}
          myRows={MY} myLoading={false} communityRows={community} communityLoading={false} onOpenMy={vi.fn()} onOpenCommunity={vi.fn()}
        />
      </div>,
    );
    fireEvent.click(screen.getByRole('tab', { name: /Community/ }));
    expect(screen.getByRole('button', { name: 'Actions for Shared piece' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rename "Shared piece" (admin)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove "Shared piece" from Community (admin)' })).toBeTruthy();
  });

  it('a non-admin gets no admin actions there', () => {
    mockIsAdmin = false;
    paneWidth = 900;
    const community: Row[] = [{ id: 'c1', title: 'Shared piece', date: '2026-01-05' }];
    render(
      <div data-testid="pane">
        <LibraryListPage
          config={cfg({ adminRename: vi.fn(), setRenamingId: vi.fn(), adminDelete: vi.fn().mockResolvedValue(undefined) })}
          myRows={MY} myLoading={false} communityRows={community} communityLoading={false} onOpenMy={vi.fn()} onOpenCommunity={vi.fn()}
        />
      </div>,
    );
    fireEvent.click(screen.getByRole('tab', { name: /Community/ }));
    expect(screen.getByRole('button', { name: 'Actions for Shared piece' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /\(admin\)/ })).toBeNull();
  });
});
