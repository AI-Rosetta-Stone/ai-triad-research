// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §8): find searches the view shown; the count names it; with no match there, the line says where the matches are.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';

vi.mock('@bridge', () => ({ isElectronMode: () => false }));
const panel = vi.hoisted(() => ({ total: 0 }));
vi.mock('./SynthesisTop', () => ({ panelFindOffsets: () => ({ total: panel.total, offsets: new Map() }) }));
vi.mock('./whyGrounding', () => ({ useWhyCamps: () => ({ status: 'hidden' }) }));

import { DebateFindBar } from './DebateFindBar';
import { useDebateFind, findCountText, findElsewhereText, FIND_DEBOUNCE_MS } from './useDebateFind';

const noop = () => {};
const bar = (over: Partial<React.ComponentProps<typeof DebateFindBar>> = {}) => render(
  <DebateFindBar input="zebra" query="zebra" onInputChange={noop} current={0} total={0} onPrev={noop} onNext={noop} onClose={noop} searchingTextView={false} view="brief" {...over} />,
);

describe('the find bar names the view and where else the matches are', () => {
  it('the count reads "3 of 12 in Brief"', () => {
    expect(findCountText('ai', 2, 12, 'Brief')).toBe('3 of 12 in Brief');
    expect(findCountText('ai', 2, 12)).toBe('3 of 12');
  });
  it('words the no-match line', () => {
    expect(findElsewhereText('Brief', { view: 'report', count: 4 })).toBe('No matches in Brief. 4 in Report.');
    expect(findElsewhereText('Report', { view: 'transcript', count: 1 })).toBe('No matches in Report. 1 in Transcript.');
    expect(findElsewhereText('Brief', null)).toBe('No matches.');
  });
  it('shows the line and a Show in <view> button; pressing it asks for that view', () => {
    const onShow = vi.fn();
    bar({ elsewhere: { view: 'transcript', count: 4 }, view: 'report', onShowElsewhere: onShow });
    expect(screen.getByText('No matches in Report. 4 in Transcript.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show in Transcript' }));
    expect(onShow).toHaveBeenCalledWith('transcript');
  });
  it('says plain "No matches." when the term is nowhere, with no button', () => {
    bar({ elsewhere: null });
    expect(screen.getByText('No matches.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Show in/ })).toBeNull();
  });
  it('without a view (the old call) it is unchanged: No matches, no button', () => {
    bar({ view: undefined });
    expect(screen.getAllByText('No matches').length).toBeGreaterThan(0);
  });
});

describe('useDebateFind: findElsewhere', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0); panel.total = 0; });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const debate = (entries: { id: string; content: string }[]) => ({ id: 'd1', transcript: entries.map(e => ({ type: 'statement', speaker: 'safetyist', ...e })) }) as never;
  const setup = (pane: 'report' | 'brief' | 'transcript', d = debate([{ id: 'e1', content: 'zebra zebra' }, { id: 'syn', content: 'zebra' }])) => {
    const hook = renderHook(() => useDebateFind(d, { entry: { id: 'syn' } } as never, { defaultTier: 'brief' as never, setEntryDisplayTier: vi.fn() as never, pane }));
    act(() => { hook.result.current.openFind(); hook.result.current.setFindInput('zebra'); });
    act(() => { vi.advanceTimersByTime(FIND_DEBOUNCE_MS); });
    return hook;
  };
  it('from the Report with no panel match: the statements, counted without the synthesis entry, offered as the Transcript', () => {
    panel.total = 0;
    const { result } = setup('report');
    expect(result.current.findTotal).toBe(0);
    expect(result.current.findElsewhere).toEqual({ view: 'transcript', count: 2 });
  });
  it('from Brief with no statement match: the Report, when the panel has matches', () => {
    panel.total = 3;
    const { result } = setup('brief', debate([{ id: 'e1', content: 'nothing here' }]));
    expect(result.current.findElsewhere).toEqual({ view: 'report', count: 3 });
  });
  it('none when this view has matches, or when the term is nowhere', () => {
    panel.total = 3;
    expect(setup('brief').result.current.findElsewhere).toBeNull(); // the statements hold it
    panel.total = 0;
    expect(setup('brief', debate([{ id: 'e1', content: 'nothing' }])).result.current.findElsewhere).toBeNull();
  });
});
