// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** @vitest-environment jsdom */
// t/3565: the screen over the made-up example run (lib/debate/reflectionReview/fixtures/example.ts).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EXAMPLE_REVIEW_DECISIONS, EXAMPLE_REVIEW_RUN } from '@lib/debate/reflectionReview/fixtures/example';
import { PastEditReview } from './PastEditReview';
import { usePastEditDrafts } from './pastEditDrafts';
import { ReviewRefusal } from './pastEditModel';
import type { PastEditActions, ScreenIdea } from './types';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
afterEach(() => { cleanup(); window.localStorage.clear(); usePastEditDrafts.setState({ runs: null }); });

const [fix, steady, failed] = EXAMPLE_REVIEW_RUN.items;
const fixDecision = EXAMPLE_REVIEW_DECISIONS.decisions['saf-desires-901'];
const stepsOf = fix.status === 'done' ? fix.steps : [];
const narrowed = { label: stepsOf[1].label, description: stepsOf[1].description };
const steadyStep = steady.status === 'done' ? steady.steps[0] : stepsOf[0];

const ideas = (): ScreenIdea[] => [
  { item: fix, current: narrowed, campName: 'Safety' },
  { item: steady, current: { label: steadyStep.label, description: steadyStep.description }, campName: 'Safety' },
  { item: failed, current: { label: 'Made-up belief', description: 'A made-up description.' }, campName: 'Acceleration' },
];

const actions = (over: Partial<PastEditActions> = {}): PastEditActions => ({
  accept: vi.fn(async () => {}), keep: vi.fn(async () => {}), skip: vi.fn(async () => {}), undo: vi.fn(async () => {}),
  retryPlainDescription: vi.fn(async () => {}), openIdea: vi.fn(), ...over,
});

const show = (a = actions(), list = ideas()) =>
  render(<PastEditReview runId="example-run" runCreatedAt={EXAMPLE_REVIEW_RUN.created_at} runUpdatedAt={EXAMPLE_REVIEW_RUN.updated_at} ideas={list} otherUnsaved={false} actions={a} onClose={() => {}} />);

const card = () => screen.getByRole('article');

describe('PastEditReview', () => {
  it('opens the first undecided idea with its id, marked differences and history', () => {
    show();
    expect(screen.getByText('Run of Dec 27 · 3 ideas · 0 decided')).toBeTruthy();
    expect(within(card()).getByText('saf-desires-901')).toBeTruthy();
    expect(within(card()).getByText(fix.status === 'done' ? fix.summary : '')).toBeTruthy();
    expect(card().querySelector('.past-edit-texts del')).toBeTruthy();
    expect(card().querySelector('.past-edit-texts ins')).toBeTruthy();
    expect(within(card()).getByText('Replaced part of the idea')).toBeTruthy();
    expect(card().querySelector('.past-edit-reworded')?.textContent).toBe('Reworded: named testers →to named school testers');
    expect(within(card()).getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', false);
  });

  it('accepts the edited title and a ticked new idea', async () => {
    const a = actions();
    show(a);
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(screen.getByLabelText('Proposed title'), { target: { value: 'Test Every Release' } });
    fireEvent.click(screen.getByLabelText('Also add this as a new idea'));
    fireEvent.click(screen.getByRole('button', { name: 'Accept and add 1 new idea' }));
    await screen.findByRole('button', { name: 'Accept and add 1 new idea' });
    expect(a.accept).toHaveBeenCalledWith(expect.objectContaining({
      nodeId: 'saf-desires-901', editedByPerson: true, text: expect.objectContaining({ label: 'Test Every Release' }), newIdeas: [expect.objectContaining({ index: 0 })],
    }));
  });

  it('says why Accept is off when the text loses its three lines', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(screen.getByLabelText('Proposed description'), { target: { value: 'one line' } });
    const accept = screen.getByRole('button', { name: 'Accept' });
    expect(accept).toHaveProperty('disabled', true);
    expect(document.getElementById(accept.getAttribute('aria-describedby') ?? '')?.textContent).toContain('three lines');
  });

  it('warns beside Accept while a new idea is unticked, and stops once ticked (t/3643)', () => {
    show();
    const warning = /This change moves details into 1 new idea that you haven't ticked/;
    expect(screen.getByText(warning)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByLabelText('Also add this as a new idea'));
    expect(screen.queryByText(warning)).toBeNull();
  });

  it('offers the order as the review lists it (t/3643)', () => {
    show();
    expect(screen.getByRole('option', { name: 'As listed in the review' })).toBeTruthy();
  });

  it('asks before a past wording replaces edited text', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(screen.getByLabelText('Proposed title'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Use this wording', hidden: true })[1]);
    expect(screen.getByLabelText('Proposed title')).toHaveProperty('value', 'Mine');
    // Beside the button that asked, with focus on the safe answer.
    expect(screen.getByRole('alertdialog').closest('li')).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Keep my text');
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(screen.getByLabelText('Proposed title')).toHaveProperty('value', narrowed.label);
  });

  it('moves to the next idea after Keep current', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Keep current' }));
    expect(await within(document.body).findByText('Why no change')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Keep a Human Able to Stop It'));
  });

  it('shows the error and stays put when saving fails', async () => {
    show(actions({ accept: vi.fn(async () => { throw new Error('disk full'); }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Not accepted.')).toBeTruthy();
    expect(screen.getByText('disk full')).toBeTruthy();
    expect(within(card()).getByText('saf-desires-901')).toBeTruthy();
  });

  it('says nothing was saved for a refusal', async () => {
    const refusal = new ReviewRefusal({ goal: 'Accept', problem: 'Another Accept is running.', location: 'test', nextSteps: [] });
    show(actions({ accept: vi.fn(async () => { throw refusal; }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText('Not accepted. Nothing was saved.')).toBeTruthy();
  });

  it('shows an accepted card with Undo', () => {
    const list = ideas();
    list[0] = { ...list[0], decision: fixDecision, current: fixDecision.final ?? null };
    show(actions(), list);
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'decided' } });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(screen.getByText('Before this Accept')).toBeTruthy();
    expect(screen.getByText(/Accepted on Dec 28, 08:00 EST/)).toBeTruthy();
  });

  it('refills an Accept that stopped before saving, with its text and ticked new idea', () => {
    const a = actions();
    const list = ideas();
    const final = { ...(fixDecision.final ?? narrowed), label: 'My Own Title' };
    list[0] = { ...list[0], recovery: 'nothing_saved', decision: { ...fixDecision, state: 'accepting', final, edited_by_person: true } };
    show(a, list);
    expect(screen.getByText('An Accept was interrupted before anything was saved.')).toBeTruthy();
    expect(screen.getByLabelText('Also add this as a new idea')).toHaveProperty('checked', true);
    fireEvent.click(screen.getByRole('button', { name: 'Accept and add 1 new idea' }));
    expect(a.accept).toHaveBeenCalledWith(expect.objectContaining({ text: final, editedByPerson: true, newIdeas: [expect.objectContaining({ index: 0 })] }));
  });

  it('does not offer again a new idea that an Undo left in place', () => {
    const list = ideas();
    list[0] = { ...list[0], decision: { ...fixDecision, state: 'undone' } };
    show(actions(), list);
    expect(screen.queryByLabelText('Also add this as a new idea')).toBeNull();
    expect(screen.getByText(/An idea added by that Accept is still there/)).toBeTruthy();
  });

  it('flags a replaced idea, and a failed one says it has no history', () => {
    const list = ideas();
    list[0] = { ...list[0], supersededBy: { id: 'saf-desires-999', label: 'Newer' } };
    show(actions(), list);
    expect(within(card()).getByText('Needs attention')).toBeTruthy();
    cleanup();
    show(actions(), ideas().slice(2));
    expect(screen.getByText('No history was saved for this idea.')).toBeTruthy();
    expect(screen.queryByText(/is removed/)).toBeNull();
  });

  it('offers the plain-description retry on an undone card too', () => {
    const a = actions();
    const list = ideas();
    list[0] = { ...list[0], decision: { ...fixDecision, state: 'undone' }, plainDescriptionMissing: true };
    show(a, list);
    fireEvent.click(screen.getByRole('button', { name: 'Retry plain description' }));
    expect(a.retryPlainDescription).toHaveBeenCalledWith('saf-desires-901');
  });

  const interrupted = (state: 'accepted' | 'undone' | 'undoing', over: Partial<ScreenIdea>): ScreenIdea[] => {
    const list = ideas();
    list[0] = { ...list[0], decision: { ...fixDecision, state }, current: fixDecision.final ?? null, ...over };
    return list;
  };
  const showAll = (list: ScreenIdea[]) => {
    show(actions(), list);
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'all' } });
    fireEvent.click(screen.getByRole('button', { name: /saf-desires-901/ }));
  };

  it('calls a stopped Undo an Undo when nothing was saved', () => {
    showAll(interrupted('accepted', { recovery: 'nothing_saved' }));
    expect(screen.getByText('An Undo was interrupted before anything was saved.')).toBeTruthy();
    expect(screen.queryByText(/An Accept was interrupted/)).toBeNull();
  });

  it('calls a stopped Undo an Undo when the app finished it', () => {
    showAll(interrupted('undone', { finishedByRecovery: true, current: narrowed }));
    expect(screen.getByText('An Undo was interrupted. It has now been finished.')).toBeTruthy();
  });

  it('calls a stopped Undo an Undo when the file matches neither text, in the banner and beside Accept', () => {
    showAll(interrupted('undoing', { recovery: 'matches_neither', current: { label: 'Other', description: 'Other.' } }));
    expect(screen.getAllByText(/An Undo was interrupted, and the file now holds neither/)).toHaveLength(2);
    expect(screen.queryByText(/This idea changed after the proposal/)).toBeNull();
  });

  it('keeps Accept off, with the reason, on an undone idea edited since', () => {
    showAll(interrupted('undone', { current: { label: 'Edited later', description: narrowed.description } }));
    expect(screen.getAllByText(/This idea changed after the proposal was made. Accept is off./).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /^(Accept|Add)/ })).toHaveProperty('disabled', true);
  });

  it('keeps Undo off, with the reason, on an accepted idea edited since', () => {
    showAll(interrupted('accepted', { current: { label: 'Edited later', description: narrowed.description } }));
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo).toHaveProperty('disabled', true);
    expect(document.getElementById(undo.getAttribute('aria-describedby') ?? '')?.textContent).toContain('edited after the Accept');
  });

  it('keeps typed text when the screen is closed and opened again', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(screen.getByLabelText('Proposed title'), { target: { value: 'Mine' } });
    cleanup();
    usePastEditDrafts.setState({ runs: null }); // as after a restart: read back from storage
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    expect(screen.getByLabelText('Proposed title')).toHaveProperty('value', 'Mine');
    expect(window.localStorage.getItem('past-edit-drafts')).toContain('Mine');
  });

  it('turns Accept on for a failed proposal only once edited', () => {
    const list = ideas().slice(2);
    show(actions(), list);
    expect(screen.getByText(/No proposal: the model/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', true);
  });
});

describe('PastEditReview after a proposal is replaced (t/3592)', () => {
  const replaced = (): ScreenIdea[] => {
    const [first, ...rest] = ideas();
    if (first.item.status !== 'done') return [first, ...rest];
    return [{ ...first, item: { ...first.item, proposal: { kind: 'new_text', label: 'A newer title', description: first.current!.description } } }, ...rest];
  };
  const title = () => screen.getByLabelText('Proposed title');

  it('shows the new proposal and offers the text typed over the old one', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    fireEvent.change(title(), { target: { value: 'Mine' } });
    cleanup();
    show(actions(), replaced());
    fireEvent.click(screen.getByRole('button', { name: 'Edit text' }));
    expect(title()).toHaveProperty('value', 'A newer title');
    expect(screen.getByRole('region', { name: 'Your earlier text' }).textContent).toContain('Mine');
    // Typing over the new one keeps the old.
    fireEvent.change(title(), { target: { value: 'Newer still' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use my earlier text' }));
    // Typed text is not replaced without asking.
    expect(title()).toHaveProperty('value', 'Newer still');
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(title()).toHaveProperty('value', 'Mine');
  });

  it('offers, and does not put in the box, text saved before the run last changed', () => {
    const [first, ...rest] = ideas();
    const skipped: ScreenIdea = { ...first, decision: { state: 'skipped', at: '2000-01-01T00:00:00Z', final: { label: 'Saved long ago', description: 'd' }, edited_by_person: true } };
    show(actions(), [skipped, ...rest]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'all' } });
    fireEvent.click(screen.getAllByRole('button', { name: /saf-desires-901/ })[0]);
    expect(screen.getByRole('region', { name: 'Your earlier text' }).textContent).toContain('Saved long ago');
  });
});
