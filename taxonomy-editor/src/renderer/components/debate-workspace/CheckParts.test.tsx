// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3814: the author checks the cuts before anything is sent.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { mergeWithNext, splitPartAt } from '@lib/debate/draftTest/parts';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';
import { CheckParts, type CheckPartsActions } from './CheckParts';
import { backOnAgenda, splitPieces } from './checkPartsModel';

afterEach(cleanup);
const part = (id: string, text: string, over: Partial<DraftPart> = {}): DraftPart => ({ id, title: text.slice(0, 12), text, after: '\n\n', state: 'not_started', entry_ids: [], ...over });
const DRAFT: DraftTest = { agenda: ['P1', 'P2'], parts: [part('P1', 'A caseworker reviews every refusal.'), part('P2', 'A person has 30 days to appeal. The agency answers within 60 days; payments continue.')] };
const spies = () => ({ onJoin: vi.fn(), onSplit: vi.fn(), onFixed: vi.fn(), onSetAgenda: vi.fn(), onContinue: vi.fn(), onBack: vi.fn() });

/** The screen over a real draft, changed by the engine's own functions. */
function Live({ actions, start = DRAFT, fixedNote }: { actions: CheckPartsActions; start?: DraftTest; fixedNote?: string }) {
  const [draft, setDraft] = useState(start);
  return <CheckParts draft={draft} sentBefore={false} fixedNote={fixedNote} recipients={{ run: 'Google' }} calls={{ fewest: 5, most: 5, ceiling: 10 }} actions={{ ...actions,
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

describe('check the parts', () => {
  it('splits at a chosen boundary and joins, focusing the result and saying so', () => {
    const actions = spies();
    render(<Live actions={actions} />);
    expect(screen.queryByRole('button', { name: 'Split part 1' })).toBeNull(); // one sentence: nothing to split
    fireEvent.click(screen.getByRole('button', { name: 'Split part 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Split here, before: The agency answers within 60 days;' }));
    expect(screen.getByRole('status').textContent).toBe('Part 2 split into parts 2 and 3.');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Part 3');
    fireEvent.click(screen.getByRole('button', { name: 'Join parts 2 and 3' }));
    expect(screen.getByRole('status').textContent).toBe('Parts 2 and 3 joined.');
    expect(screen.getAllByRole('article')).toHaveLength(2);
  });
  it('leaves Escape as cancel, and nothing sends before Continue', () => {
    const actions = spies();
    render(<Live actions={actions} fixedNote="Seven years." />);
    fireEvent.click(screen.getByRole('button', { name: 'Split part 2' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Can’t change' })[0]);
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Leave off the agenda' })[0]);
    expect(screen.getByText('2 parts: 1 on the agenda, 1 left off.')).toBeTruthy();
    expect(screen.getByText('What you said is fixed')).toBeTruthy();
    expect(actions.onContinue).not.toHaveBeenCalled();
    expect(screen.getByText('The first look takes 5 AI calls, or up to 10 if replies have to be asked for again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to the first look' }));
    expect(actions.onContinue).toHaveBeenCalledOnce();
  });
  it('offers no join or split for a debated part, and no Continue with everything left off', () => {
    render(<CheckParts draft={{ agenda: [], parts: [part('P1', 'A. B.', { state: 'done' }), part('P2', 'C. D.')] }} sentBefore recipients={{ run: 'X' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={spies()} />);
    expect(screen.queryByRole('button', { name: /Join parts/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Split part 1' })).toBeNull();
    expect(screen.getByText('Already debated, so it can’t be joined or split.')).toBeTruthy();
    expect(screen.queryByText('Nothing has been sent to the AI yet.')).toBeNull();
    expect(screen.getByText('Keep at least one part.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Continue to the first look/ })).toHaveProperty('disabled', true);
  });
});

describe('who receives the draft (t/3809)', () => {
  it.each([
    [{ run: 'Google', check: 'Anthropic' }, 'Continuing sends your draft to Google and Anthropic, under their terms.'],
    [{ run: 'Google' }, 'Continuing sends your draft to Google, under its terms.'],
    [{ run: null }, 'Continuing sends your draft to your Ollama server.'],
    [{ run: null, check: 'Google' }, 'Continuing sends your draft to your Ollama server, and to Google under its terms.'],
  ])('%j', (recipients, line) => {
    render(<CheckParts draft={DRAFT} sentBefore={false} recipients={recipients} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={spies()} />);
    expect(screen.getByText(line)).toBeTruthy();
  });
});

describe('the way back says where it goes (Design, t/3778#30)', () => {
  it.each([[false, 'Back to my debates'], [true, 'Back to the agenda']])('sentBefore %s', (sentBefore, name) => {
    const actions = spies();
    render(<CheckParts draft={DRAFT} sentBefore={sentBefore} recipients={{ run: 'Google' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={actions} />);
    fireEvent.click(screen.getByRole('button', { name }));
    expect(actions.onBack).toHaveBeenCalledTimes(1);
  });
});

describe('a reader who may not run the draft (t/3871)', () => {
  it('cannot Continue, is told why, and can still go back', () => {
    const actions = spies();
    render(<CheckParts draft={DRAFT} sentBefore={false} recipients={{ run: 'Google' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} runOff="Not on this plan." actions={actions} />);
    expect(screen.getByText('Not on this plan.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue to the first look' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Back to my debates' })).toHaveProperty('disabled', false);
  });
});

describe('above Continue (t/3871)', () => {
  it('shows the warnings and a reason that can hold a button', () => {
    const add = vi.fn();
    render(<CheckParts draft={DRAFT} sentBefore={false} recipients={{ run: 'Google' }} calls={{ fewest: 1, most: 1, ceiling: 1 }} actions={spies()}
      warnings={['Google may read it.']} runOff={<p>Needs a key. <button type="button" onClick={add}>Add a key</button></p>} />);
    expect(screen.getByText('Google may read it.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a key' }));
    expect(add).toHaveBeenCalled();
  });
});
