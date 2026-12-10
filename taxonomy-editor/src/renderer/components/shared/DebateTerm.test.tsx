// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1531: <Term entry={…}>, the debate glossary popup (Design docs/ux/debate-glossary.md §3): preview vs pinned, text as text, turn links,
// admin-only Edit, the entity card and its states.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import type { DebateGlossaryEntry } from '@lib/debate/debateGlossary';

const getEntity = vi.fn();
vi.mock('@bridge', () => ({ api: { getEntity: (ref: string) => getEntity(ref) }, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { Term } from './Term';
import { collapseTurnRuns, turnsToShow, originLine, DebateTerm } from './DebateTerm';

const text = (over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-the-merged-design', term: 'the merged design', aliases: [], kind: 'text', definition: 'A shared plan with a fiduciary collective.',
  origin: 'ai', source_turns: [22, 25, 30], updated_at: '2026-12-07T00:00:00Z', ...over,
});
const entity = (over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry =>
  text({ id: 'g-cppa', term: 'the CPPA', kind: 'entity', definition: undefined, entity_ref: 'ent-467', origin: 'admin', source_turns: [], ...over });
const ent = (extra: Record<string, unknown> = {}) => ({
  kind: 'entity', ref: { kind: 'entity', id: 'ent-467' },
  record: { id: 'ent-467', name: 'California Privacy Protection Agency', entity_type: 'organization', description: 'The state agency that enforces the CCPA.', description_provenance: 'ai-drafted', ...extra },
});

beforeEach(() => getEntity.mockReset());

describe('collapseTurnRuns / turnsToShow / originLine', () => {
  it('collapses runs and sorts', () => {
    expect(collapseTurnRuns([30, 22, 23, 24, 22])).toEqual([{ start: 22, end: 24 }, { start: 30, end: 30 }]);
  });
  it('shows up to 6 numbers, else the first 5 and the rest as a count', () => {
    expect(turnsToShow([1, 2, 3, 4, 5, 6])).toEqual({ runs: [{ start: 1, end: 6 }], more: 0 });
    expect(turnsToShow([1, 3, 5, 7, 9, 11, 13, 15])).toEqual({ runs: [1, 3, 5, 7, 9].map(n => ({ start: n, end: n })), more: 3 });
  });
  it('words the origin', () => {
    expect(originLine(text())).toBe('Generated from this debate');
    expect(originLine(text({ origin: 'admin' }))).toBe('Defined by an admin');
    expect(originLine(text({ origin: 'admin', drafted_by_ai: true }))).toBe('Drafted by AI, edited by an admin');
  });
});

describe('Term entry (text)', () => {
  it('previews on focus (tooltip, no buttons) and pins on click (dialog named by the term)', () => {
    render(<Term entry={text()} />);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    fireEvent.focus(trigger);
    expect(screen.getByRole('tooltip').textContent).toContain('A shared plan with a fiduciary collective.');
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'the merged design' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    fireEvent.click(trigger);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders the definition as text, never as HTML', () => {
    render(<Term entry={text({ definition: '<img src=x onerror=alert(1)> **bold**' })} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('<img src=x onerror=alert(1)> **bold**');
  });

  it('turn numbers are buttons that call onTurnClick and close the card', () => {
    const onTurnClick = vi.fn();
    render(<Term entry={text()} onTurnClick={onTurnClick} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    fireEvent.click(screen.getByRole('button', { name: '25' }));
    expect(onTurnClick).toHaveBeenCalledWith(25);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('turnLabel sets the button text (and the run ends) while onTurnClick still gets the raw index', () => {
    const onTurnClick = vi.fn();
    render(<Term entry={text({ source_turns: [22, 23, 24, 25] })} onTurnClick={onTurnClick} turnLabel={(n) => `S${n + 1}`} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    expect(screen.queryByRole('button', { name: '22' })).toBeNull();
    expect(screen.getByRole('button', { name: 'S23' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'S26' }));
    expect(onTurnClick).toHaveBeenCalledWith(25);
  });

  it('the From turns line reads with each comma against its link and a range inside one nowrap run (t/1681)', () => {
    render(<Term entry={text({ source_turns: [25, 35, 37, 38] })} turnLabel={(n) => `S${n + 1}`} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    const line = screen.getByText(/From turns/);
    expect(line.textContent).toBe('From turns S26, S36, S38-S39');
    expect(line.textContent).not.toMatch(/ ,| -|- /);
    const runs = [...line.querySelectorAll('.debate-term-run')];
    expect(runs.map(r => r.textContent)).toEqual(['S26,', 'S36,', 'S38-S39']);
    // the range is one element, so it never breaks inside; the line may break only at the wbr between runs
    expect(runs[2].querySelectorAll('button')).toHaveLength(2);
    expect(line.querySelectorAll('wbr')).toHaveLength(2);
    // the last run has no trailing comma
    expect(runs[2].textContent?.endsWith(',')).toBe(false);
  });

  it('a single turn has no wbr and no comma', () => {
    render(<Term entry={text({ source_turns: [25] })} turnLabel={(n) => `S${n + 1}`} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    const line = screen.getByText(/From turns/);
    expect(line.textContent).toBe('From turns S26');
    expect(line.querySelectorAll('wbr')).toHaveLength(0);
  });

  it('Edit is admin-only', () => {
    const onEdit = vi.fn();
    const { unmount } = render(<Term entry={text()} onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    unmount();
    render(<Term entry={text()} isAdmin onEdit={onEdit} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'g-the-merged-design' }));
  });

  it('Escape closes a pinned card and returns focus to the term', () => {
    render(<Term entry={text()} />);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Escape in the card leaves no tooltip behind: refocusing the term does not re-open a preview', () => {
    render(<Term entry={text()} />);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('the X on a pinned card leaves no tooltip behind', () => {
    render(<Term entry={text()} />);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('a later keyboard focus on the term still opens a preview after a close', () => {
    render(<Term entry={text()} />);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    act(() => { trigger.blur(); });
    act(() => { trigger.focus(); });
    expect(screen.getByRole('tooltip')).toBeTruthy();
  });

  it('a pinned card has a close button at any width (no width-dependent rendering) and a keyboard-focus preview has none (t/1864)', () => {
    render(<Term entry={text()} />);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    act(() => { trigger.focus(); });
    expect(screen.getByRole('tooltip')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /close/i })).toBeNull();
    fireEvent.click(trigger);
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: /close/i })).toBeTruthy();
  });

  it('an outside press closes the card', () => {
    render(<Term entry={text()} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the app glossary Term is unchanged', () => {
    render(<Term term="Steelman" />);
    expect(screen.getByRole('button', { name: 'Steelman' })).toBeTruthy();
  });
});

describe('Term entry (entity)', () => {
  it('loads the entity card with chips and Open entity', async () => {
    getEntity.mockResolvedValue(ent());
    const onOpenEntity = vi.fn();
    render(<Term entry={entity()} onOpenEntity={onOpenEntity} />);
    fireEvent.click(screen.getByRole('button', { name: 'the CPPA' }));
    expect(screen.getByRole('status').textContent).toBe('Loading…');
    await screen.findByText('California Privacy Protection Agency');
    expect(getEntity).toHaveBeenCalledWith('ent-467');
    expect(screen.getByText('organization')).toBeTruthy();
    expect(screen.getByTitle('Written by an AI and not yet reviewed').textContent).toBe('AI-drafted');
    expect(screen.getByText('Linked from this debate as “the CPPA”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open entity' }));
    expect(onOpenEntity).toHaveBeenCalledWith('ent-467');
  });

  it('an absent description_provenance reads as Human-authored (grandfathered)', async () => {
    getEntity.mockResolvedValue(ent({ description_provenance: undefined }));
    render(<Term entry={entity()} />);
    fireEvent.click(screen.getByRole('button', { name: 'the CPPA' }));
    await screen.findByText('Human-authored');
  });

  it('says so when the entity no longer exists, and offers Edit to an admin', async () => {
    getEntity.mockResolvedValue({ kind: 'not_found', ref: { kind: 'entity', id: 'ent-467' } });
    render(<Term entry={entity()} isAdmin onEdit={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'the CPPA' }));
    await screen.findByText('This entity no longer exists.');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open entity' })).toBeNull();
  });

  it('shows a Retry on a load failure and loads on retry', async () => {
    getEntity.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(ent());
    render(<Term entry={entity()} />);
    fireEvent.click(screen.getByRole('button', { name: 'the CPPA' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('California Privacy Protection Agency')).toBeTruthy());
  });

  it('does not fetch until the card opens', () => {
    render(<Term entry={entity()} />);
    expect(getEntity).not.toHaveBeenCalled();
  });
});

describe('Term entry placement in a scroll container (t/1531, Design blocker 1)', () => {
  // jsdom has no layout: the container, the term and the card get the rectangles of the real case, 390 wide in the shell (rail 64 px, content 326 px).
  const rect = (left: number, right: number, top = 100): DOMRect => ({ left, right, top, bottom: top + 20, width: right - left, height: 20, x: left, y: top, toJSON: () => ({}) });
  const withRects = (container: [number, number], tipLeft: number) => vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('debate-scroll-content')) return rect(container[0], container[1]);
    if (this.classList.contains('debate-term-tooltip')) return rect(tipLeft, tipLeft + 120);
    return rect(0, 0);
  });
  const open = () => {
    render(<div className="debate-scroll-content"><Term entry={text()} /></div>);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    return screen.getByRole('dialog') as HTMLElement;
  };

  it('sizes the card to the container (326 -> 310) and shifts it so its right edge is 8 px inside the container', () => {
    const spy = withRects([64, 390], 300);
    const card = open();
    expect(card.style.getPropertyValue('--debate-term-max')).toBe('310px');
    expect(card.style.transform).toBe('translateX(-228px)'); // 390 - 8 - (300 + 310)
    spy.mockRestore();
  });

  it('keeps the 8 px margin from the VISIBLE edge when the container has a scrollbar gutter (rect 72-382, clientWidth 302)', () => {
    const spy = withRects([72, 382], 300);
    const cw = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('debate-scroll-content') ? 302 : 0; });
    const card = open();
    expect(card.style.getPropertyValue('--debate-term-max')).toBe('286px'); // min(320, 302 - 16)
    expect(card.style.transform).toBe('translateX(-220px)'); // visible right 374 - 8 - (300 + 286)
    cw.mockRestore();
    spy.mockRestore();
  });

  it('hover preview then pin keeps the shift: the pinned re-measure sees the card unshifted, not at its already-moved position', () => {
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('debate-scroll-content')) return rect(64, 390);
      if (this.classList.contains('debate-term-tooltip')) {
        const dx = parseFloat((this as HTMLElement).style.transform.replace(/[^-\d.]/g, '')) || 0; // a real browser reports the transformed position
        return rect(300 + dx, 420 + dx);
      }
      return rect(0, 0);
    });
    render(<div className="debate-scroll-content"><Term entry={text()} /></div>);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    fireEvent.focus(trigger); // preview
    expect((screen.getByRole('tooltip') as HTMLElement).style.transform).toBe('translateX(-228px)');
    fireEvent.click(trigger); // pin
    expect((screen.getByRole('dialog') as HTMLElement).style.transform).toBe('translateX(-228px)');
    spy.mockRestore();
  });

  it('never slides the card under the rail: its left edge stays 8 px inside the container', () => {
    const spy = withRects([64, 390], 66);
    const card = open();
    expect(card.style.transform).toBe('translateX(6px)'); // 64 + 8 - 66
    spy.mockRestore();
  });

  it('keeps the 320 px width and no shift on a wide container, and falls back to the window without one', () => {
    let spy = withRects([64, 1280], 300);
    let card = open();
    expect(card.style.getPropertyValue('--debate-term-max')).toBe('320px');
    expect(card.style.transform).toBe('translateX(0px)');
    spy.mockRestore();
    cleanup();
    spy = withRects([0, 0], 300);
    render(<Term entry={text()} />);
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    card = screen.getByRole('dialog') as HTMLElement;
    expect(card.style.getPropertyValue('--debate-term-max')).toBe(`${Math.min(320, window.innerWidth - 16)}px`);
    spy.mockRestore();
  });
});

describe('Term card flips below when a sticky bar covers its top (t/1724)', () => {
  const rect = (top: number, left = 70): DOMRect => ({ left, right: left + 120, top, bottom: top + 20, width: 120, height: 20, x: left, y: top, toJSON: () => ({}) });
  const original = document.elementFromPoint;
  afterEach(() => { document.elementFromPoint = original; vi.restoreAllMocks(); });
  const probe = vi.fn();
  const openWith = (covering: (card: HTMLElement) => Element | null, cardTop = 60, cardLeft = 70) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('debate-scroll-content')) return rect(0, 64);
      if (this.classList.contains('debate-term-tooltip')) return rect(cardTop, cardLeft);
      return rect(0, 0);
    });
    render(<div className="debate-scroll-content"><div data-testid="bar" /><Term entry={text()} /></div>);
    probe.mockReset();
    document.elementFromPoint = ((x: number, y: number) => { probe(x, y); return covering(document.querySelector('.debate-term-tooltip') as HTMLElement); }) as typeof document.elementFromPoint;
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' }));
    return screen.getByRole('dialog') as HTMLElement;
  };

  it('flips below when something other than the card is at its top edge, although the card is well inside the window', () => {
    const card = openWith(() => screen.getByTestId('bar'));
    expect(card.className).toContain('glossary-term-tooltip--below');
  });

  it('probes once, 8 px inside the left edge of the card and 2 px below its top edge (never above it, never its body)', () => {
    openWith((c) => c, 60, 70);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(78, 62);
  });

  it('keeps the probe inside the window: x is clamped to 0 on the left and to innerWidth - 1 on the right', () => {
    openWith((c) => c, 60, -50);
    expect(probe).toHaveBeenLastCalledWith(0, 62);
    cleanup();
    openWith((c) => c, 60, window.innerWidth + 50);
    expect(probe).toHaveBeenLastCalledWith(window.innerWidth - 1, 62);
  });

  it('stays above when the card itself is at its top edge', () => {
    const card = openWith((c) => c);
    expect(card.className).not.toContain('glossary-term-tooltip--below');
  });

  it('stays above when nothing answers the point (no layout)', () => {
    const card = openWith(() => null);
    expect(card.className).not.toContain('glossary-term-tooltip--below');
  });

  it('still flips below when the card runs off the window top', () => {
    const card = openWith((c) => c, 2);
    expect(card.className).toContain('glossary-term-tooltip--below');
  });

  it('keeps the card below when it is measured again (preview, then pinned): the bar covers it only while it is above', () => {
    // The bar is at the card's top only when the card is above its term; once it is below, nothing covers it.
    const card = openWith((c) => (c.classList.contains('glossary-term-tooltip--below') ? c : screen.getByTestId('bar')));
    expect(card.className).toContain('glossary-term-tooltip--below');
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' })); // pinned -> closed
    fireEvent.focus(screen.getByRole('button', { name: 'the merged design' })); // preview
    fireEvent.click(screen.getByRole('button', { name: 'the merged design' })); // preview -> pinned: measured again
    expect((screen.getByRole('dialog') as HTMLElement).className).toContain('glossary-term-tooltip--below');
  });
});

describe('DebateTerm card prop (t/1605)', () => {
  it('replaces the card body and puts its actions before Close in the pinned card; the preview has no actions', () => {
    const closeSpy = vi.fn();
    render(<Term entry={text()} card={{ body: <span>Custom body</span>, actions: (close) => <button type="button" onClick={() => { closeSpy(); close(); }}>Custom action</button> }} />);
    const trigger = screen.getByRole('button', { name: 'the merged design' });
    fireEvent.focus(trigger);
    expect(screen.getByText('Custom body')).toBeInTheDocument();
    expect(screen.queryByText('A shared plan with a fiduciary collective.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Custom action' })).toBeNull();
    fireEvent.click(trigger);
    const action = screen.getByRole('button', { name: 'Custom action' });
    const close = screen.getByRole('button', { name: 'Close' });
    expect(action.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(action);
    expect(closeSpy).toHaveBeenCalled();
    expect(screen.queryByText('Custom body')).toBeNull();
  });
});

describe('Term entry (entity): More info link and AI note (t/1695)', () => {
  it('shows the AI note and the More info link, in that order after the description, before Linked from', async () => {
    getEntity.mockResolvedValue(ent({ external_refs: [{ label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/CPPA' }] }));
    render(<Term entry={entity()} />);
    fireEvent.click(screen.getByRole('button', { name: 'the CPPA' }));
    const link = await screen.findByRole('link', { name: /^More info: Wikipedia/ });
    const note = screen.getByText('Written by an AI and not yet reviewed.');
    const linked = screen.getByText('Linked from this debate as “the CPPA”');
    expect(note.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(linked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('no refs: no link; human-edited: no AI note', async () => {
    getEntity.mockResolvedValue(ent({ description_provenance: 'human-edited' }));
    render(<Term entry={entity()} />);
    fireEvent.click(screen.getByRole('button', { name: 'the CPPA' }));
    await screen.findByText('Human-edited');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText('Written by an AI and not yet reviewed.')).toBeNull();
  });
});

describe('the card is drawn in a portal (t/1827, docs/ux/debate-term-marks-everywhere.md §7)', () => {
  const trigger = () => screen.getByRole('button', { name: 'the merged design' });
  const clipped = () => render(<div style={{ overflow: 'hidden', height: 10 }} data-testid="clip"><Term entry={text()} /></div>);

  it('is a child of document.body, outside an overflow:hidden host, for a preview and a pinned card', () => {
    clipped();
    fireEvent.focus(trigger());
    const preview = screen.getByRole('tooltip');
    expect(preview.parentElement).toBe(document.body);
    expect(screen.getByTestId('clip').contains(preview)).toBe(false);
    fireEvent.click(trigger());
    const pinned = screen.getByRole('dialog');
    expect(pinned.parentElement).toBe(document.body);
    expect(screen.getByTestId('clip').contains(pinned)).toBe(false);
  });

  it('is fixed against the term: its left edge is the term\'s first line, and it sits above it (bottom edge) until flipped below (top edge)', () => {
    clipped();
    const line = { left: 120, top: 300, right: 200, bottom: 320, width: 80, height: 20, x: 120, y: 300, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(trigger(), 'getClientRects').mockReturnValue([line] as unknown as DOMRectList);
    const cardRect = { left: 120, top: 200, right: 240, bottom: 294, width: 120, height: 94, x: 120, y: 200, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return this.classList.contains('debate-term-tooltip') ? cardRect : ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect); });
    fireEvent.click(trigger());
    const card = screen.getByRole('dialog') as HTMLElement;
    expect(card.style.left).toBe('120px');
    expect(card.style.bottom).toBe(`${window.innerHeight - 300}px`);
    expect(card.style.top).toBe('auto');
  });

  it('a press inside the card is inside; a press elsewhere closes it', () => {
    clipped();
    fireEvent.click(trigger());
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Escape in the card closes it and returns focus to the term', () => {
    clipped();
    fireEvent.click(trigger());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('Tab from the pinned term enters the card (it is not next in the document); Shift+Tab from its first control returns to the term', () => {
    clipped();
    fireEvent.click(trigger());
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: 'Tab' });
    const first = screen.getByRole('dialog').querySelector('button')!;
    expect(first).toBeTruthy();
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(trigger());
  });

  it('moving from the term onto the card does not close a preview (the card is a React child of the term through the portal)', () => {
    vi.useFakeTimers();
    try {
      clipped();
      fireEvent.pointerEnter(trigger().parentElement!, { pointerType: 'mouse' });
      act(() => { vi.advanceTimersByTime(400); });
      const card = screen.getByRole('tooltip');
      fireEvent.pointerOut(trigger().parentElement!, { pointerType: 'mouse', relatedTarget: card });
      fireEvent.pointerOver(card, { pointerType: 'mouse', relatedTarget: trigger() });
      expect(screen.queryByRole('tooltip')).not.toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('a preview closes when the page scrolls its term out of view; a pinned card stays', () => {
    clipped();
    const gone = { left: 0, top: -80, right: 80, bottom: -60, width: 80, height: 20, x: 0, y: -80, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(trigger(), 'getClientRects').mockReturnValue([gone] as unknown as DOMRectList);
    fireEvent.focus(trigger());
    expect(screen.queryByRole('tooltip')).not.toBeNull();
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(trigger());
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(screen.queryByRole('dialog')).not.toBeNull();
  });
});

// Quality's mutation pass on t/1827 (p/57#752): the keyboard handlers of the term and its card, each branch pinned.
describe('keyboard handlers of the term and its portal card (t/1827)', () => {
  const trigger = () => screen.getByRole('button', { name: 'the merged design' });
  const withCard = (body: React.ReactNode) => (
    <DebateTerm entry={text()} card={{ body }} />
  );

  it('Shift+Tab on a pinned term does not enter the card and is not cancelled', () => {
    render(<Term entry={text()} />);
    fireEvent.click(trigger());
    trigger().focus();
    const notPrevented = fireEvent.keyDown(trigger(), { key: 'Tab', shiftKey: true });
    expect(notPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it('Tab on a hover preview (not pinned) does not enter the card and is not cancelled', () => {
    render(withCard(<button type="button">inside</button>));
    fireEvent.focus(trigger());
    trigger().focus();
    expect(screen.getByRole('tooltip')).toBeTruthy();
    const notPrevented = fireEvent.keyDown(trigger(), { key: 'Tab' });
    expect(notPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it('Tab from the pinned term into the card cancels the default, so focus really moves', () => {
    render(<Term entry={text()} />);
    fireEvent.click(trigger());
    trigger().focus();
    const notPrevented = fireEvent.keyDown(trigger(), { key: 'Tab' });
    expect(notPrevented).toBe(false);
    expect(document.activeElement).not.toBe(trigger());
  });

  it('Shift+Tab returns to the term only from the first control, not from a later one', () => {
    render(<Term entry={text()} />);
    fireEvent.click(trigger());
    const buttons = Array.from(screen.getByRole('dialog').querySelectorAll<HTMLElement>('button'));
    expect(buttons.length).toBeGreaterThan(1);
    buttons[1].focus();
    const notPrevented = fireEvent.keyDown(buttons[1], { key: 'Tab', shiftKey: true });
    expect(notPrevented).toBe(true);
    expect(document.activeElement).toBe(buttons[1]);
    buttons[0].focus();
    expect(fireEvent.keyDown(buttons[0], { key: 'Tab', shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it('Escape inside the card and on the term does not bubble to a parent handler', () => {
    const outer = vi.fn();
    render(<div onKeyDown={outer}><Term entry={text()} /></div>);
    fireEvent.click(trigger());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger());
    fireEvent.keyDown(trigger(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });

  it('blur from the term into the card keeps a preview open; blur elsewhere closes it', () => {
    render(withCard(<button type="button">inside</button>));
    fireEvent.focus(trigger());
    const card = screen.getByRole('tooltip');
    fireEvent.blur(trigger(), { relatedTarget: card.querySelector('button') });
    expect(screen.queryByRole('tooltip')).not.toBeNull();
    fireEvent.blur(trigger(), { relatedTarget: document.body });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('the first card control may be a link or a tabindex element, not only a button or input', () => {
    const { unmount } = render(withCard(<><a href="#x">a link</a><button type="button">later</button></>));
    fireEvent.click(trigger());
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'a link' }));
    unmount();
    cleanup();
    render(withCard(<><span tabIndex={0} data-testid="ti">focusable</span><button type="button">later</button></>));
    fireEvent.click(trigger());
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByTestId('ti'));
  });
});
