// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767 (t/1765 B): sub-crumbs. A pane calls useSubCrumbs(); LocationBarHost appends them after the place's crumbs, clears them on unmount and on a place
// change, a sub-crumb with onSelect is a button (no history), the last crumb is aria-current, updates are silent, and Back / new window ignore them.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, cleanup } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import userEvent from '@testing-library/user-event';
import { LocationBarHost } from './LocationBarHost';
import { navHistory } from '../../navigation';
import { useSubCrumbs, __resetSubCrumbsForTests, titleSelectFor, type SubCrumb } from '../../navigation/subCrumbs';
import type { HistoryEntry } from '../../navigation/types';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useChatStore } from '../../hooks/useChatStore';
import { useOpEdStore } from '../../hooks/useOpEdStore';
import { useInquiryStore } from '../../hooks/useInquiryStore';
import { useBreakpoint } from '../../hooks/useBreakpoint';

vi.mock('../../hooks/useBreakpoint');
vi.mock('../settings/HelpDialog', () => ({ HelpDialog: () => <div /> }));
vi.mock('../../hooks/useTaxonomyStore');
vi.mock('../../hooks/useDebateStore');
vi.mock('../../hooks/useChatStore');
vi.mock('../../hooks/useOpEdStore');
vi.mock('../../hooks/useInquiryStore');
vi.mock('../../navigation');
vi.mock('../../navigation/restore');

const entry = (path: string, placeKey: string, label: string): HistoryEntry => ({ path, placeKey, label, timestamp: 0 });
const HOME = entry('/', 'rosetta-stone', 'Rosetta Stone');
const CHAT1 = entry('/chat/c1', 'chat:c1', 'Chat: First chat');
const CHAT2 = entry('/chat/c2', 'chat:c2', 'Chat: Second chat');

function historyAt(entries: HistoryEntry[], index: number): void {
  const h = vi.mocked(navHistory);
  h.entries.mockReturnValue(entries);
  h.index.mockReturnValue(index);
  h.current.mockReturnValue(entries[index] ?? null);
  h.canGoBack.mockReturnValue(index > 0);
  h.canGoForward.mockReturnValue(false);
}

function openChat(id: string, title: string): void {
  vi.mocked(useTaxonomyStore).mockReturnValue({ activeTab: 'chat', selectedNodeId: null } as never);
  vi.mocked(useDebateStore).mockReturnValue({ activeDebate: null } as never);
  vi.mocked(useChatStore).mockReturnValue({ activeChat: { id, topic: title } } as never);
  vi.mocked(useOpEdStore).mockReturnValue({ selectedSetId: null, sets: [] } as never);
  vi.mocked(useInquiryStore).mockReturnValue({ result: null, jobId: null } as never);
}

const DEBATE1 = entry('/debate/d1', 'debate:d1', 'Debate: First debate');

function openDebate(id: string, topic: string): void {
  vi.mocked(useTaxonomyStore).mockReturnValue({ activeTab: 'debate', selectedNodeId: null } as never);
  vi.mocked(useDebateStore).mockReturnValue({ activeDebate: { id, topic: { original: topic, final: topic } } } as never);
  // The Share button of a debate item reads the stores' getState() (debatePublisher); a signed-out viewer has no share action.
  const active = { id, topic: { original: topic, final: topic } };
  Object.assign(useDebateStore, { getState: () => ({ activeDebate: active }) });
  Object.assign(useTaxonomyStore, { getState: () => ({ communityServerUrl: null }) });
  vi.mocked(useChatStore).mockReturnValue({ activeChat: null } as never);
  vi.mocked(useOpEdStore).mockReturnValue({ selectedSetId: null, sets: [] } as never);
  vi.mocked(useInquiryStore).mockReturnValue({ result: null, jobId: null } as never);
}

/** A pane that publishes sub-crumbs and a title action. */
function TitlePane({ onTitle, crumbs = SUB }: { onTitle?: () => void; crumbs?: SubCrumb[] | null }) {
  useSubCrumbs(crumbs, onTitle ? { titleSelect: onTitle } : undefined);
  return null;
}

const SUB: SubCrumb[] = [
  { key: 'view', text: 'Brief' },
  { key: 'group', text: 'Cross examination' },
  { key: 'section', text: 'Round 2' },
];

/** A pane that extends the breadcrumb. */
function Pane({ crumbs }: { crumbs: SubCrumb[] | null }) {
  useSubCrumbs(crumbs);
  return null;
}
/** A second pane that can be mounted alongside the first. */
function Other({ crumbs }: { crumbs: SubCrumb[] | null }) {
  useSubCrumbs(crumbs);
  return null;
}
const crumbTexts = () => within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getAllByRole('listitem').map(li => li.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  __resetSubCrumbsForTests();
  vi.mocked(navHistory).subscribe.mockReturnValue(() => {});
  vi.mocked(useBreakpoint).mockReturnValue('desktop' as never);
  historyAt([HOME, CHAT1], 1);
  openChat('c1', 'First chat');
});
afterEach(() => { cleanup(); });

describe('sub-crumbs on the location bar (t/1767)', () => {
  it('appends the pane crumbs after the place crumbs; the deepest is aria-current=location', () => {
    renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    expect(crumbTexts()).toEqual(['Chat', 'First chat', 'Brief', 'Cross examination', 'Round 2']);
    const current = screen.getByText('Round 2').closest('li')!;
    expect(current).toHaveAttribute('aria-current', 'location');
    expect(screen.getByText('Brief').closest('li')).not.toHaveAttribute('aria-current');
  });

  it('removes them when the pane unmounts', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    expect(screen.getByText('Round 2')).toBeInTheDocument();
    rerender(<LocationBarHost />);
    expect(crumbTexts()).toEqual(['Chat', 'First chat']);
  });

  it('null (or an empty list) removes them while the pane stays mounted', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    rerender(<><LocationBarHost /><Pane crumbs={null} /></>);
    expect(crumbTexts()).toEqual(['Chat', 'First chat']);
    rerender(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    expect(screen.getByText('Round 2')).toBeInTheDocument();
    rerender(<><LocationBarHost /><Pane crumbs={[]} /></>);
    expect(crumbTexts()).toEqual(['Chat', 'First chat']);
  });

  it('follows the pane: new crumbs replace the old ones', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    rerender(<><LocationBarHost /><Pane crumbs={[{ key: 'view', text: 'Report' }, { key: 'section', text: 'Disputes' }]} /></>);
    expect(crumbTexts()).toEqual(['Chat', 'First chat', 'Report', 'Disputes']);
  });

  it('clears them when the place changes under a pane that does not update them', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    expect(screen.getByText('Round 2')).toBeInTheDocument();
    historyAt([HOME, CHAT1, CHAT2], 2);
    openChat('c2', 'Second chat');
    rerender(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    expect(screen.queryByText('Round 2')).toBeNull();
    expect(crumbTexts()).toEqual(['Chat', 'Second chat']);
  });

  it('place isolation: crumbs set on place A never show on place B, and returning to A does not resurrect them', () => {
    const tree = () => <><LocationBarHost /><Pane key="a" crumbs={SUB} /></>; // the same pane, the same crumbs, never re-set (a fresh element so the bar re-renders)
    const { rerender } = renderWithTopic(tree());
    expect(screen.getByText('Round 2')).toBeInTheDocument();
    historyAt([HOME, CHAT1, CHAT2], 2);
    openChat('c2', 'Second chat');
    rerender(tree());
    expect(crumbTexts()).toEqual(['Chat', 'Second chat']); // not shown on B
    historyAt([HOME, CHAT1, CHAT2], 1);
    openChat('c1', 'First chat');
    rerender(tree());
    expect(crumbTexts()).toEqual(['Chat', 'First chat']); // cleared on the way out: not resurrected on the way back
  });

  it('owner isolation: a second pane replaces the first; the first unmounting or setting null leaves the second pane crumbs', () => {
    const OTHER: SubCrumb[] = [{ key: 'view', text: 'Report' }, { key: 'section', text: 'Disputes' }];
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane key="a" crumbs={SUB} /></>);
    rerender(<><LocationBarHost /><Pane key="a" crumbs={SUB} /><Other key="b" crumbs={OTHER} /></>); // b mounts later: last write wins
    expect(crumbTexts()).toEqual(['Chat', 'First chat', 'Report', 'Disputes']);
    rerender(<><LocationBarHost /><Pane key="a" crumbs={null} /><Other key="b" crumbs={OTHER} /></>); // a sets null: not b's slot to clear
    expect(crumbTexts()).toEqual(['Chat', 'First chat', 'Report', 'Disputes']);
    rerender(<><LocationBarHost /><Other key="b" crumbs={OTHER} /></>); // a unmounts: same
    expect(crumbTexts()).toEqual(['Chat', 'First chat', 'Report', 'Disputes']);
    rerender(<><LocationBarHost /></>); // b unmounts: now it is gone
    expect(crumbTexts()).toEqual(['Chat', 'First chat']);
  });

  it('a changed crumb text under the same key updates the bar', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={[{ key: 'section', text: 'Round 2' }]} /></>);
    rerender(<><LocationBarHost /><Pane crumbs={[{ key: 'section', text: 'Round 3' }]} /></>);
    expect(crumbTexts()).toEqual(['Chat', 'First chat', 'Round 3']);
  });

  it('gaining or losing an onSelect under the same key and text switches the crumb between text and button', async () => {
    const onSelect = vi.fn();
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={[{ key: 'view', text: 'Brief' }, { key: 'section', text: 'Round 2' }]} /></>);
    expect(screen.queryByRole('button', { name: 'Brief' })).toBeNull();
    rerender(<><LocationBarHost /><Pane crumbs={[{ key: 'view', text: 'Brief', onSelect }, { key: 'section', text: 'Round 2' }]} /></>);
    await userEvent.click(screen.getByRole('button', { name: 'Brief' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('a sub-crumb with onSelect is a button that calls onSelect and adds no history; the last one (the current crumb) is a button too (t/1851)', async () => {
    const onSelect = vi.fn();
    renderWithTopic(<><LocationBarHost /><Pane crumbs={[{ key: 'view', text: 'Brief', onSelect }, { key: 'section', text: 'Round 2', onSelect: vi.fn() }]} /></>);
    const button = screen.getByRole('button', { name: 'Brief' });
    await userEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(navHistory.push).not.toHaveBeenCalled();
    expect(navHistory.replace).not.toHaveBeenCalled();
    expect(navHistory.back).not.toHaveBeenCalled();
    const current = screen.getByRole('button', { name: 'Round 2' });
    expect(current.closest('li')).toHaveAttribute('aria-current', 'location');
  });

  it('calls the latest onSelect closure, not the one from the first render', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={[{ key: 'view', text: 'Brief', onSelect: first }, { key: 'x', text: 'Here' }]} /></>);
    rerender(<><LocationBarHost /><Pane crumbs={[{ key: 'view', text: 'Brief', onSelect: second }, { key: 'x', text: 'Here' }]} /></>);
    await userEvent.click(screen.getByRole('button', { name: 'Brief' }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('does not announce sub-crumb updates', () => {
    const { container, rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    rerender(<><LocationBarHost /><Pane crumbs={[{ key: 'view', text: 'Transcript' }, { key: 'section', text: 'Round 3' }]} /></>);
    expect(container.querySelector('.nav-locbar-live')?.textContent).toBe('');
  });

  it('Back ignores them: its name and target come from the history', async () => {
    renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    const back = screen.getByRole('button', { name: 'Back to Rosetta Stone' });
    await userEvent.click(back);
    expect(navHistory.back).toHaveBeenCalledTimes(1);
  });

  it('the phone bar stays ← title: no sub-crumbs', () => {
    vi.mocked(useBreakpoint).mockReturnValue('phone' as never);
    renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    expect(screen.queryByText('Round 2')).toBeNull();
  });

  it('a second pane replacing the first, then unmounting, leaves no stale crumbs from the first', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><Pane crumbs={SUB} /></>);
    rerender(<><LocationBarHost /><Pane crumbs={SUB} /><div /></>);
    act(() => {});
    rerender(<LocationBarHost />);
    expect(crumbTexts()).toEqual(['Chat', 'First chat']);
  });
});

describe('the title action a pane publishes for a debate item (t/1852)', () => {
  beforeEach(() => {
    historyAt([HOME, DEBATE1], 1);
    openDebate('d1', 'First debate');
  });

  it('without a titleSelect the debate title crumb stays plain text', () => {
    renderWithTopic(<><LocationBarHost /><TitlePane /></>);
    expect(screen.queryByRole('button', { name: 'First debate' })).toBeNull();
    expect(screen.getByText('First debate').closest('li')!.querySelector('button')).toBeNull();
  });

  it('with a titleSelect the title crumb is a button that calls it and pushes no history', async () => {
    const onTitle = vi.fn();
    renderWithTopic(<><LocationBarHost /><TitlePane onTitle={onTitle} /></>);
    await userEvent.click(screen.getByRole('button', { name: 'First debate' }));
    expect(onTitle).toHaveBeenCalledTimes(1);
    expect(vi.mocked(navHistory).push).not.toHaveBeenCalled();
  });

  it('works with no sub-crumbs at all, and the click calls the latest closure', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderWithTopic(<><LocationBarHost /><TitlePane crumbs={null} onTitle={first} /></>);
    rerender(<><LocationBarHost /><TitlePane crumbs={null} onTitle={second} /></>);
    await userEvent.click(screen.getByRole('button', { name: 'First debate' }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('is removed when the pane unmounts', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><TitlePane onTitle={vi.fn()} /></>);
    expect(screen.getByRole('button', { name: 'First debate' })).toBeInTheDocument();
    rerender(<LocationBarHost />);
    expect(screen.queryByRole('button', { name: 'First debate' })).toBeNull();
    expect(titleSelectFor('debate:d1')).toBeUndefined();
  });

  it('is removed when the pane stops publishing it', () => {
    const { rerender } = renderWithTopic(<><LocationBarHost /><TitlePane onTitle={vi.fn()} /></>);
    rerender(<><LocationBarHost /><TitlePane /></>);
    expect(screen.queryByRole('button', { name: 'First debate' })).toBeNull();
  });

  it('place isolation: it never applies to another place', () => {
    const onTitle = vi.fn();
    expect(titleSelectFor('debate:d1')).toBeUndefined();
    renderWithTopic(<><LocationBarHost /><TitlePane onTitle={onTitle} /></>);
    expect(titleSelectFor('debate:d1')).toBeDefined();
    expect(titleSelectFor('debate:d2')).toBeUndefined();
  });

  it('is not applied at phone width (the bar stays back + title)', () => {
    vi.mocked(useBreakpoint).mockReturnValue('phone' as never);
    renderWithTopic(<><LocationBarHost /><TitlePane onTitle={vi.fn()} /></>);
    expect(screen.queryByRole('button', { name: 'First debate' })).toBeNull();
  });
});
