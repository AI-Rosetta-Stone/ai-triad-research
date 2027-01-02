// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3814: the author checks the cuts before anything is sent.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { mergeWithNext, splitPartAt } from '@lib/debate/draftTest/parts';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { CheckParts, FIXED_LABEL, FIXED_NOTE, type CheckPartsActions } from './CheckParts';
import { backOnAgenda, splitPieces } from './checkPartsModel';

afterEach(cleanup);
const part = (id: string, text: string, over: Partial<DraftPart> = {}): DraftPart => ({ id, title: text.slice(0, 12), text, after: '\n\n', state: 'not_started', entry_ids: [], ...over });
const DRAFT: DraftTest = { agenda: ['P1', 'P2'], parts: [part('P1', 'A caseworker reviews every refusal.'), part('P2', 'A person has 30 days to appeal. The agency answers within 60 days; payments continue.')] };
const spies = () => ({ onJoin: vi.fn(), onSplit: vi.fn(), onFixed: vi.fn(), onSetAgenda: vi.fn(), onStart: vi.fn(), onBack: vi.fn() });

/** The screen over a real draft, changed by the engine's own functions. */
function Live({ actions, start = DRAFT, fixedNote }: { actions: CheckPartsActions; start?: DraftTest; fixedNote?: string }) {
  const [draft, setDraft] = useState(start);
  return <CheckParts readers={3} draft={draft} sentBefore={false} fixedNote={fixedNote} readers={3} recipients={{ run: 'Google' }} calls={{ fewest: 5, most: 5, ceiling: 10 }} actions={{ ...actions,
    onJoin: id => { actions.onJoin(id); setDraft(d => mergeWithNext(d, id)); },
    onSplit: (id, at) => { actions.onSplit(id, at); setDraft(d => splitPartAt(d, id, at)); },
    onSetAgenda: ids => { actions.onSetAgenda(ids); setDraft(d => ({ ...d, agenda: ids })); } }} />;
}

describe('split points', () => {
  it('cuts at sentences, semicolons and lines, never leaving an empty side', () => {
    expect(splitPieces('One. Two; three\nfour.  ').map(p => p.text)).toEqual(['One.', 'Two;', 'three', 'four.']);
    expect(splitPieces('Only one sentence.')).toHaveLength(1);
  });
  it('puts a part back where the draft had it', () => {
    expect(backOnAgenda(['P3', 'P1'], ['P1', 'P2', 'P3'], 'P2')).toEqual(['P2', 'P3', 'P1']);
    expect(backOnAgenda(['P1'], ['P1', 'P2'], 'P2')).toEqual(['P1', 'P2']);
  });
});

describe('the start of a test', () => {
  it('splits at a chosen boundary and joins, focusing the result and saying so', () => {
    const actions = spies();
    render(<Live actions={actions} />);
    expect(screen.getByRole('heading', { name: 'Check what will be read' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Split passage 1 in two' })).toBeNull(); // one sentence: nothing to split
    fireEvent.click(screen.getByRole('button', { name: 'Split passage 2 in two' }));
    fireEvent.click(screen.getByRole('button', { name: 'Split here, before: The agency answers within 60 days;' }));
    expect(screen.getByRole('status').textContent).toBe('Passage 2 split into passages 2 and 3.');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Passage 3');
    fireEvent.click(screen.getByRole('button', { name: 'Join passage 2 with the next' }));
    expect(screen.getByRole('status').textContent).toBe('Passages 2 and 3 joined.');
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });
  it('leaves Escape as cancel, says the cost, and nothing sends before Start', () => {
    const actions = spies();
    render(<Live actions={actions} fixedNote="Seven years." />);
    fireEvent.click(screen.getByRole('button', { name: 'Split passage 2 in two' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    fireEvent.click(screen.getAllByRole('checkbox', { name: FIXED_LABEL })[0]);
    expect(actions.onFixed).toHaveBeenCalledWith('P1', true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Test passage 1: Passage 1' }));
    expect(screen.getByText('Left out of the test')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Test passage 1: Passage 1' })).toHaveProperty('checked', false);
    expect(screen.getByText('What you said is fixed')).toBeTruthy();
    expect(actions.onStart).not.toHaveBeenCalled();
    expect(screen.getByText('Uses your Google key. Usually 5 AI calls, never more than 10.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start the test' }));
    expect(actions.onStart).toHaveBeenCalledOnce();
  });
  it('is shorter for a draft of one section, which cannot be left out', () => {
    render(<CheckParts readers={2} draft={{ agenda: ['P1'], parts: [part('P1', 'One. Two.', { fixed: true })] }} sentBefore={false} recipients={{ run: 'Google', check: 'Anthropic' }} calls={{ fewest: 3, most: 11, ceiling: 22 }} actions={spies()} />);
    expect(screen.getByRole('heading', { name: 'Ready to test your draft' })).toBeTruthy();
    expect(screen.getByText('Two AI critics are ready.')).toBeTruthy();
    expect(screen.getByText(FIXED_NOTE)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /^Test passage/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Split in two' })).toBeTruthy();
    expect(screen.getByText('Uses your Google key, and your Anthropic key to double-check what the critics find. Usually 3 to 11 AI calls, never more than 22.')).toBeTruthy();
  });
  it('offers no join or split for a debated section, and no Start with everything left out', () => {
    render(<CheckParts readers={3} draft={{ agenda: [], parts: [part('P1', 'A. B.', { state: 'done' }), part('P2', 'C. D.')] }} sentBefore recipients={{ run: 'X' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={spies()} />);
    expect(screen.queryByRole('button', { name: /Join passage/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Split passage 1 in two' })).toBeNull();
    expect(screen.getByText('Already debated, so it can’t be joined or split.')).toBeTruthy();
    expect(screen.queryByText('Step 2 of 2 · nothing has been sent yet')).toBeNull();
    expect(screen.getByText('Keep at least one passage.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start the test' })).toHaveProperty('disabled', true);
  });
});

describe('each section in full (t/3979)', () => {
  const long = `First line about the terms. ${'More detail follows here. '.repeat(12)}\nThe very last words.`;
  const part = (n: number) => ({ id: `P${n}`, title: `Cut title ${n}`, text: long, after: '', state: 'not_started' as const, entry_ids: [] });
  const show = (count: number, agenda?: string[]) => {
    const parts = Array.from({ length: count }, (_, i) => part(i + 1));
    const noop = vi.fn();
    render(<CheckParts draft={{ agenda: agenda ?? parts.map(p => p.id), parts }} sentBefore={false} readers={3} recipients={{ run: 'Anthropic', check: null }} calls={{ fewest: 3, most: 9, ceiling: 18 }}
      actions={{ onJoin: noop, onSplit: noop, onFixed: noop, onSetAgenda: noop, onStart: noop, onBack: noop }} />);
  };

  it('folds a long passage behind its word count, whole, with the tick outside the fold', () => {
    show(2);
    const card = screen.getByRole('article', { name: 'Passage 1' });
    expect(card.querySelector('.cp-text')!.textContent).toBe(long);
    const fold = card.querySelector('details')!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toMatch(/^\d+ words · show the text$/);
    expect(fold.querySelector('summary input')).toBeNull();
    expect(card.textContent).not.toContain('Cut title');
    expect(screen.queryByRole('button', { name: 'Skip to Start' })).toBeNull();
  });

  it('opens and hides the text of every passage with one button (t/4004)', () => {
    show(3);
    const folds = () => [...document.querySelectorAll('details')].map(d => d.open);
    fireEvent.click(screen.getByRole('button', { name: 'Show the text of every passage' }));
    expect(folds()).toEqual([true, true, true]);
    fireEvent.click(screen.getByRole('button', { name: 'Hide the text of every passage' }));
    expect(folds()).toEqual([false, false, false]);
  });

  it('says the AI calls before the first section, for the passages kept', () => {
    show(2);
    const line = screen.getByText(/^Testing 2 passages usually takes /);
    expect(line.textContent).toMatch(/3 to 9 AI calls, never more than 18/);
    expect(line.className).toBe('');
    expect(line.compareDocumentPosition(screen.getByRole('article', { name: 'Passage 1' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    show(1);
    expect(screen.getByText(/^Testing your draft usually takes /)).toBeTruthy();
    cleanup();
    show(3, ['P2']);
    expect(screen.getByText(/^Testing 1 passage usually takes /)).toBeTruthy();
  });

  it('offers a way past a long list to Start', () => {
    show(8);
    expect(screen.queryByRole('button', { name: 'Skip to Start' })).toBeNull();
    cleanup();
    show(9);
    fireEvent.click(screen.getByRole('button', { name: 'Skip to Start' }));
    expect(document.activeElement?.contains(screen.getByRole('button', { name: 'Start the test' }))).toBe(true);
    expect(document.activeElement?.classList.contains('cp-footer')).toBe(true);
  });
});

describe('who receives the draft (t/3809)', () => {
  it.each([
    [{ run: 'Google', check: 'Anthropic' }, 'Starting sends your draft to Google and Anthropic, under their terms.'],
    [{ run: 'Google' }, 'Starting sends your draft to Google, under its terms.'],
    [{ run: null }, 'Starting sends your draft to your Ollama server.'],
    [{ run: null, check: 'Google' }, 'Starting sends your draft to your Ollama server, and to Google under its terms.'],
  ])('%j', (recipients, line) => {
    render(<CheckParts readers={3} draft={DRAFT} sentBefore={false} recipients={recipients} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={spies()} />);
    expect(screen.getByText(line)).toBeTruthy();
  });
});

describe('the way back says where it goes (Design, t/3778#30)', () => {
  it.each([[false, 'Back to my debates'], [true, 'Back to the results']])('sentBefore %s', (sentBefore, name) => {
    const actions = spies();
    render(<CheckParts readers={3} draft={DRAFT} sentBefore={sentBefore} recipients={{ run: 'Google' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={actions} />);
    fireEvent.click(screen.getByRole('button', { name }));
    expect(actions.onBack).toHaveBeenCalledTimes(1);
  });
});

describe('a reader who may not run the draft (t/3871)', () => {
  it('cannot start, is told why, and can still go back', () => {
    const actions = spies();
    render(<CheckParts readers={3} draft={DRAFT} sentBefore={false} recipients={{ run: 'Google' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} runOff="Not on this plan." actions={actions} />);
    expect(screen.getByText('Not on this plan.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start the test' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Back to my debates' })).toHaveProperty('disabled', false);
  });
});

describe('above Start (t/3871)', () => {
  it('shows the warnings and a reason that can hold a button', () => {
    const add = vi.fn();
    render(<CheckParts readers={3} draft={DRAFT} sentBefore={false} recipients={{ run: 'Google' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={spies()}
      warnings={['Google may read it.']} runOff={<p>Needs a key. <button type="button" onClick={add}>Add a key</button></p>} />);
    expect(screen.getByText('Google may read it.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
    expect(add).toHaveBeenCalled();
  });
});

describe('what a test will cost (t/4004)', () => {
  const show = (estimate?: Parameters<typeof CheckParts>[0]['estimate']) =>
    render(<CheckParts readers={3} draft={DRAFT} sentBefore={false} recipients={{ run: 'Google' }} calls={{ fewest: 3, most: 14, ceiling: 28 }} estimate={estimate} actions={spies()} />);
  const calls = { fewest: 3, most: 14, ceiling: 28 };

  it('says dollars as a range only when the model has a price', () => {
    show({ calls, usd: { low: 0.4, high: 2.3 } });
    expect(screen.getByText(/It would cost about \$0\.40 to \$2\.30\./)).toBeTruthy();
    cleanup();
    show({ calls });
    expect(document.body.textContent).not.toContain('$');
    cleanup();
    show();
    expect(document.body.textContent).not.toContain('$');
  });

  it('names a passage by the draft\u2019s own heading where it has one', () => {
    const headed = { agenda: ['P1', 'P2'], parts: [part('P1', 'Appeals\n\nA person has 30 days.'), part('P2', 'The agency answers.')] };
    render(<CheckParts readers={3} draft={headed} sentBefore={false} recipients={{ run: 'Google' }} calls={calls} actions={spies()} />);
    expect(screen.getByRole('checkbox', { name: 'Test passage 1: Appeals' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Test passage 2: Passage 2' })).toBeTruthy();
  });
});
