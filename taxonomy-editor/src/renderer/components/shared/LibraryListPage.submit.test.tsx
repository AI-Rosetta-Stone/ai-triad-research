// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1741 (Design docs/ux/oped-submit-to-community.md): the op-ed library's Submit to Community action, and the newest-first default order.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { LibraryListPage } from './LibraryListPage';
import type { LibraryListPageConfig } from './LibraryListPage.types';

const { recordMock } = vi.hoisted(() => ({ recordMock: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));
let mockAuth: { anonymous?: boolean } | null = { anonymous: false };
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => mockAuth }));
let mockIsAdmin = false;
vi.mock('../../hooks/useIsAdmin', () => ({ useIsAdmin: () => mockIsAdmin }));
let mockBreakpoint = 'desktop';
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => mockBreakpoint }));
vi.mock('../../navigation/openInWindow', () => ({ canOpenInNewWindow: () => false, openPlaceInNewWindow: vi.fn() }));

interface Row { id: string; title: string; date: string }
const MY: Row[] = [
  { id: 'old', title: 'Oldest', date: '2026-01-01' },
  { id: 'new', title: 'Newest', date: '2026-03-01' },
  { id: 'mid', title: 'Middle', date: '2026-02-01' },
];
const COMMUNITY: Row[] = [
  { id: 'c-old', title: 'Community old', date: '2026-01-05' },
  { id: 'c-new', title: 'Community new', date: '2026-02-05' },
];
const byDate = (a: Row, b: Row) => new Date(a.date).getTime() - new Date(b.date).getTime();

function cfg(over: Partial<LibraryListPageConfig<Row, Row>> = {}): LibraryListPageConfig<Row, Row> {
  return {
    title: 'Op-Ed Studies', newLabel: '+ New', onNew: vi.fn(), showEdit: false, anonymousHasMyContent: true, titleHeader: 'Title',
    columns: [{ key: 'date', header: 'Date', width: '110px', sortable: true, compare: (a, b) => byDate(a as Row, b as Row), render: (r: Row) => r.date }],
    getTitle: (r: Row) => r.title, secondaryLine: () => null,
    searchPlaceholderMy: 'Search…', searchPlaceholderCommunity: 'Search community…',
    filter: (rows) => rows as Row[], exportFormats: [{ key: 'markdown', label: 'Markdown' }],
    onExportMy: vi.fn(), onExportCommunity: vi.fn(), onShare: vi.fn(), onCopy: vi.fn(),
    ...over,
  };
}
function page(over: Partial<LibraryListPageConfig<Row, Row>> = {}) {
  return render(<LibraryListPage config={cfg(over)} myRows={MY} myLoading={false} communityRows={COMMUNITY} communityLoading={false} onOpenMy={vi.fn()} onOpenCommunity={vi.fn()} />);
}
const titles = () => screen.getAllByRole('row').slice(1).map((r) => r.textContent ?? '');

beforeEach(() => { vi.clearAllMocks(); mockAuth = { anonymous: false }; mockIsAdmin = false; mockBreakpoint = 'desktop'; });

describe('newest first by default (t/1741)', () => {
  it('lists the rows newest first when the page names a date column and no sort is set', () => {
    page({ defaultSortKey: () => 'date' });
    const t = titles();
    expect(t[0]).toContain('Newest');
    expect(t[1]).toContain('Middle');
    expect(t[2]).toContain('Oldest');
  });

  it('keeps the order it was given when the page names no default (and for a tab whose own order stands)', () => {
    page({ defaultSortKey: (v) => (v === 'my' ? undefined : 'date') });
    expect(titles()[0]).toContain('Oldest');
    fireEvent.click(screen.getByRole('tab', { name: /Community/ }));
    expect(titles()[0]).toContain('Community new');
  });

  it('applies to the Community tab as well', () => {
    page({ defaultSortKey: () => 'date' });
    fireEvent.click(screen.getByRole('tab', { name: /Community/ }));
    expect(titles()[0]).toContain('Community new');
  });

  it('a column sort the reader picks wins, and clearing it comes back to newest first', () => {
    page({ defaultSortKey: () => 'date' });
    const header = screen.getByRole('columnheader', { name: /Date/ });
    fireEvent.click(within(header).getByRole('button', { name: /Date/ }));
    expect(titles()[0]).toContain('Oldest'); // ascending
    fireEvent.click(within(header).getByRole('button', { name: /Date/ }));
    expect(titles()[0]).toContain('Newest'); // descending
    fireEvent.click(within(header).getByRole('button', { name: /Date/ }));
    expect(header).toHaveAttribute('aria-sort', 'none');
    expect(titles()[0]).toContain('Newest'); // cleared: newest first again
  });

  it('keeps equal dates in their given order', () => {
    const tied = [{ id: 'a', title: 'A', date: '2026-01-01' }, { id: 'b', title: 'B', date: '2026-01-01' }];
    render(<LibraryListPage config={cfg({ defaultSortKey: () => 'date' })} myRows={tied} myLoading={false} communityRows={[]} communityLoading={false} onOpenMy={vi.fn()} onOpenCommunity={vi.fn()} />);
    expect(titles()[0]).toContain('A');
  });
});

describe('Submit to Community on a My row (t/1741)', () => {
  const submitBtn = () => screen.getAllByRole('button', { name: 'Submit to Community' })[0];

  it('a page that does not opt in keeps the Share button and its toast', () => {
    const onShare = vi.fn();
    page({ onShare });
    expect(screen.queryByRole('button', { name: 'Submit to Community' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Share' })[0]);
    expect(onShare).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Share link copied')).toBeTruthy();
  });

  it('is labelled Submit to Community and asks first: nothing is submitted until Submit is pressed', () => {
    const onShare = vi.fn().mockResolvedValue(undefined);
    page({ submitToCommunity: true, onShare });
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    fireEvent.click(submitBtn());
    const d = screen.getByRole('dialog', { name: 'Submit to the community?' });
    expect(d.getAttribute('aria-modal')).toBe('true');
    expect(onShare).not.toHaveBeenCalled();
    expect(screen.queryByText('Share link copied')).toBeNull();
  });

  it('the confirm names the review queue for a non-admin, with Cancel focused first and Esc cancelling', () => {
    const onShare = vi.fn();
    page({ submitToCommunity: true, onShare });
    fireEvent.click(submitBtn());
    expect(screen.getByText('Your op-ed goes to the review queue. An admin approves it before it appears under Community.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Submit' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onShare).not.toHaveBeenCalled();
  });

  it('the confirm says published right away for an admin, and the button reads Publish', () => {
    mockIsAdmin = true;
    page({ submitToCommunity: true });
    fireEvent.click(submitBtn());
    expect(screen.getByText('As an admin, your op-ed is published to Community right away. It skips the review queue.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy();
  });

  it('submits the row, then ONE toast: Submitted for review (non-admin)', async () => {
    const onShare = vi.fn().mockResolvedValue(undefined);
    page({ submitToCommunity: true, onShare });
    fireEvent.click(screen.getAllByRole('button', { name: 'Submit to Community' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByText('Submitted for review');
    expect(onShare).toHaveBeenCalledTimes(1);
    expect(onShare.mock.calls[0][0]).toMatchObject({ id: 'new' }); // the second My row
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getAllByRole('status').filter((s) => s.classList.contains('lib-toast'))).toHaveLength(1);
    expect(screen.queryByText('Share link copied')).toBeNull();
  });

  it('the toast says Published to the community for an admin', async () => {
    mockIsAdmin = true;
    page({ submitToCommunity: true, onShare: vi.fn().mockResolvedValue(undefined) });
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Published to the community');
  });

  it('while the submit runs the button reads Submitting… and is disabled; Escape does not close it', async () => {
    let finish!: () => void;
    page({ submitToCommunity: true, onShare: () => new Promise<void>((r) => { finish = r; }) });
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    const busy = await screen.findByRole('button', { name: 'Submitting…' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    finish();
    await screen.findByText('Submitted for review');
  });

  it('busy does not stick: a second submit in the same session has an enabled Submit button (Quality must-add 4)', async () => {
    const onShare = vi.fn().mockResolvedValue(undefined);
    page({ submitToCommunity: true, onShare });
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByText('Submitted for review');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getAllByRole('button', { name: 'Submit to Community' })[1]);
    const second = screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement;
    expect(second.disabled).toBe(false);
    fireEvent.click(second);
    await waitFor(() => expect(onShare).toHaveBeenCalledTimes(2));
  });

  it('the failure path also frees the button for a retry', async () => {
    const onShare = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined);
    page({ submitToCommunity: true, onShare });
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(onShare).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Submitting…' })).toBeNull());
    fireEvent.click(screen.getAllByRole('button', { name: 'Submit to Community' })[0]);
    expect((screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a failure toasts the server's reason as an error, once, and records it", async () => {
    const err = Object.assign(new Error('x'), { problem: 'POST /api/community/submit failed with HTTP 400: {"error":"Quota reached for op-eds"}' });
    page({ submitToCommunity: true, onShare: vi.fn().mockRejectedValue(err) });
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByText('Quota reached for op-eds');
    expect(screen.queryByText('Submitted for review')).toBeNull();
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'library-submit' }));
  });

  it('a duplicate says Already shared to the community.', async () => {
    const err = Object.assign(new Error('x'), { problem: 'HTTP 409: {"error":"This item has already been submitted"}' });
    page({ submitToCommunity: true, onShare: vi.fn().mockRejectedValue(err) });
    fireEvent.click(submitBtn());
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByText('Already shared to the community.');
  });

  it('for a guest the action stays, is aria-disabled with the hint, never submits, and toasts why', () => {
    mockAuth = { anonymous: true };
    const onShare = vi.fn();
    page({ submitToCommunity: true, onShare });
    const btn = submitBtn();
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.hasAttribute('disabled')).toBe(false);
    expect(btn.getAttribute('title')).toBe('Sign in to submit');
    fireEvent.click(btn);
    expect(screen.getByText('Sign in to submit to the community.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onShare).not.toHaveBeenCalled();
  });

  it('in the phone menu it is the same item, with a second line for a guest', async () => {
    mockBreakpoint = 'phone';
    mockAuth = { anonymous: true };
    page({ submitToCommunity: true });
    fireEvent.click(screen.getAllByRole('button', { name: /more|actions/i })[0]);
    const item = await screen.findByRole('menuitem', { name: /Submit to Community/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(within(item).getByText('Sign in to submit')).toBeTruthy();
    fireEvent.click(item);
    expect(screen.getByText('Sign in to submit to the community.')).toBeTruthy();
  });

  it('in the phone menu a signed-in user gets the confirm', async () => {
    mockBreakpoint = 'phone';
    page({ submitToCommunity: true });
    fireEvent.click(screen.getAllByRole('button', { name: /more|actions/i })[0]);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Submit to Community/ }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Submit to the community?' })).toBeTruthy());
  });
});

describe('the confirm names what the page lists (t/1745)', () => {
  it('says chat for a Chats page, and keeps op-ed by default', () => {
    page({ submitToCommunity: true, submitNoun: 'chat' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Submit to Community' })[0]);
    expect(screen.getByText('Your chat goes to the review queue. An admin approves it before it appears under Community.')).toBeTruthy();
    expect(screen.queryByText(/op-ed/)).toBeNull();
  });

  it('says debate for an admin on a Debates page', () => {
    mockIsAdmin = true;
    page({ submitToCommunity: true, submitNoun: 'debate' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Submit to Community' })[0]);
    expect(screen.getByText('As an admin, your debate is published to Community right away. It skips the review queue.')).toBeTruthy();
  });
});
