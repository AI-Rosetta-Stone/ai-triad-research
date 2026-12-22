// t/1322: Find in debate: count wording, the 2-character start and 200 ms debounce, wrap-around,
// and the card switch to the full statement when the current match is in a card on another view.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook as rtlRenderHook, act, render as rtlRender, screen } from '@testing-library/react';

vi.mock('@bridge', () => ({ isElectronMode: () => false }));
vi.mock('./SynthesisTop', () => ({ panelFindOffsets: () => ({ total: 0 }) }));

import { useDebateFind, findCountText, findAnnouncement, effectiveQuery, FIND_DEBOUNCE_MS } from './useDebateFind';
import { DebateFindBar } from './DebateFindBar';

import { topicWrapper } from '../../topic/testing';
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;
const renderHook = ((cb: Parameters<typeof rtlRenderHook>[0], options?: Parameters<typeof rtlRenderHook>[1]) => rtlRenderHook(cb, { ...options, wrapper: topicWrapper() })) as typeof rtlRenderHook;

const debate = (entries: { id: string; content: string; display_tier?: string; type?: string }[]) =>
  ({ id: 'd1', transcript: entries.map(e => ({ type: 'statement', speaker: 'safetyist', ...e })) }) as never;

describe('find wording (t/1322)', () => {
  it("counts read 'N of M' and 'No matches'; nothing before a query", () => {
    expect(findCountText('', 0, 0)).toBe('');
    expect(findCountText('ai', 0, 0)).toBe('No matches');
    expect(findCountText('ai', 2, 12)).toBe('3 of 12');
    expect(findAnnouncement('ai', 2, 12)).toBe('3 of 12 matches');
    expect(findAnnouncement('ai', 0, 0)).toBe('No matches');
  });

  it('starts at 2 characters', () => {
    expect(effectiveQuery('a')).toBe('');
    expect(effectiveQuery(' a ')).toBe('');
    expect(effectiveQuery('ab')).toBe('ab');
  });
});

describe('useDebateFind (t/1322)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  const setup = (d: never, defaultTier = 'detailed') => {
    const setEntryDisplayTier = vi.fn();
    const hook = renderHook(() => useDebateFind(d, null, { defaultTier: defaultTier as never, setEntryDisplayTier: setEntryDisplayTier as never }));
    act(() => hook.result.current.openFind());
    return { hook, setEntryDisplayTier };
  };

  it('debounces 200 ms, matches case-insensitively, and wraps around', () => {
    const { hook } = setup(debate([{ id: 'e1', content: 'AI and ai' }, { id: 'e2', content: 'more Ai' }]));
    act(() => hook.result.current.setFindInput('ai'));
    expect(hook.result.current.findQuery).toBe('');
    act(() => { vi.advanceTimersByTime(FIND_DEBOUNCE_MS); });
    expect(hook.result.current.findQuery).toBe('ai');
    expect(hook.result.current.findTotal).toBe(3);
    act(() => hook.result.current.findPrev());
    expect(hook.result.current.findCurrentIndex).toBe(2);
    act(() => hook.result.current.findNext());
    expect(hook.result.current.findCurrentIndex).toBe(0);
  });

  it('switches the current match\'s card to the full statement when it is on Brief, Why or How', () => {
    const { hook, setEntryDisplayTier } = setup(debate([
      { id: 'e1', content: 'alpha', display_tier: 'detailed' },
      { id: 'e2', content: 'alpha', display_tier: 'reasoning' },
    ]), 'brief');
    act(() => hook.result.current.setFindInput('alpha'));
    act(() => { vi.advanceTimersByTime(FIND_DEBOUNCE_MS); });
    expect(setEntryDisplayTier).not.toHaveBeenCalled();
    act(() => hook.result.current.findNext());
    expect(setEntryDisplayTier).toHaveBeenCalledWith('e2', 'detailed');
  });

  it("says 'Searching the Text view' only while the View is Why or How", () => {
    expect(setup(debate([]), 'detailed').hook.result.current.searchingTextView).toBe(false);
    expect(setup(debate([]), 'why').hook.result.current.searchingTextView).toBe(true);
    expect(setup(debate([]), 'reasoning').hook.result.current.searchingTextView).toBe(true);
  });

  it('close clears the query', () => {
    const { hook } = setup(debate([{ id: 'e1', content: 'alpha' }]));
    act(() => hook.result.current.setFindInput('alpha'));
    act(() => { vi.advanceTimersByTime(FIND_DEBOUNCE_MS); });
    act(() => hook.result.current.closeFind());
    expect(hook.result.current.findVisible).toBe(false);
    expect(hook.result.current.findInput).toBe('');
    expect(hook.result.current.findQuery).toBe('');
  });
});

describe('DebateFindBar (t/1322)', () => {
  const props = { input: 'ai', query: 'ai', onInputChange: vi.fn(), onPrev: vi.fn(), onNext: vi.fn(), onClose: vi.fn() };

  it('announces the count in a polite live region and shows the helper only for Why/How', () => {
    const { rerender } = render(<DebateFindBar {...props} current={2} total={12} searchingTextView={false} />);
    expect(screen.getByRole('status')).toHaveTextContent('3 of 12 matches');
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByText('Searching the Text view')).toBeNull();
    rerender(<DebateFindBar {...props} current={0} total={0} searchingTextView />);
    expect(screen.getByRole('status')).toHaveTextContent('No matches');
    expect(screen.getByText('Searching the Text view')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next match' })).toBeDisabled();
  });
});
