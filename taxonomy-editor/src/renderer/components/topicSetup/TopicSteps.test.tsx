// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193: the issue and sub-topic steps send the person's choices to the commands, in the shapes the commands take and give.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import type { SetupFlow } from './setupTypes';

const h = vi.hoisted(() => ({ run: vi.fn(), scope: vi.fn(), subtopics: vi.fn() }));
vi.mock('@bridge', () => ({ api: { setTopicDraftWaiting: () => {}, runTopicCommand: h.run, cancelTopicCommand: vi.fn(), onTopicCommandProgress: () => () => {}, readTopicSetupScope: h.scope, readTopicSetupSubtopics: h.subtopics } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { FrameStep } from './FrameStep';
import { __resetTopicRunsForTests } from './useTopicStep';
import { SubtopicStep, subtopicCountNote } from './SubtopicStep';

const done = (result: unknown) => ({ command: 'x', status: 'Completed', calls: 1, costUsd: 0.02, done: [], remaining: [], result });
const flow = (stages: object = {}) => ({ schemaVersion: 1, revision: 1, budgetUsd: 5, flagged: [], stages }) as unknown as SetupFlow;
const props = () => ({ onOpenStep: vi.fn(), onLeave: vi.fn(), onSaved: vi.fn(), onOpenSettings: vi.fn() });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });

beforeEach(() => {
  __resetTopicRunsForTests();
  h.run.mockReset();
  h.scope.mockResolvedValue({ state: 'absent' });
  h.subtopics.mockResolvedValue({ state: 'absent' });
});
afterEach(cleanup);

describe('step 1, the issue', () => {
  it('checks the wording, takes a rewrite, and approves only after the id is confirmed', async () => {
    const p = props();
    h.run.mockResolvedValueOnce(done({
      checks: { single_issue: { pass: true, reason: 'One question.' }, two_sided: { pass: false, reason: 'Only one side.' } },
      rewrites: [{ sentence: 'Should the region build tidal power?', why: 'Neutral.' }],
      topicId: 'tidal-power', domainPhrase: 'tidal power', coreProposition: 'It should.', tensions: ['Cost'],
    })).mockResolvedValueOnce(done({}));
    await act(async () => { render(<FrameStep flow={flow()} {...p} />); });
    type(/The issue/, 'Tidal power is good?');
    expect(screen.getByRole('button', { name: 'Approve and continue' })).toBeDisabled();
    await press('Check wording');
    expect(screen.getByText('Reasonable people could disagree (warning):')).toBeInTheDocument();
    await press('Use this');
    type(/In scope/, 'The estuary\n\nThe grid');
    await press('Approve and continue');
    expect(screen.getByText('The short id cannot change after this. Continue?')).toBeInTheDocument();
    await press('Continue');
    expect(h.run.mock.calls[1]![0]).toMatchObject({
      command: 'Set-TopicIssue',
      params: { Issue: 'Should the region build tidal power?', TopicId: 'tidal-power', DomainPhrase: 'tidal power', ScopeIn: ['The estuary', 'The grid'], ScopeOut: [], BudgetUsd: 5, CoreProposition: 'It should.', Tension: ['Cost'] },
    });
    expect(p.onSaved).toHaveBeenLastCalledWith(true);
  });
});

describe('step 1, Check wording while the automatic save runs (t/3194)', () => {
  it('waits for the save, then is sent once', async () => {
    const sent: string[] = [];
    let finishSave = () => {};
    h.run.mockImplementation(({ command }: { command: string }) => {
      sent.push(command);
      if (command !== 'Save-TopicDraft') return Promise.resolve(done({}));
      return new Promise(end => { finishSave = () => end(done({})); });
    });
    await act(async () => { render(<FrameStep flow={flow()} {...props()} />); });
    type(/The issue/, 'Tidal power is good?');
    await vi.waitFor(() => expect(sent).toEqual(['Save-TopicDraft']), { timeout: 3000 });
    await press('Check wording');
    expect(sent).toEqual(['Save-TopicDraft']);
    await act(async () => { finishSave(); });
    expect(sent).toEqual(['Save-TopicDraft', 'Test-TopicIssue']);
  });
});

describe('step 2, sub-topics', () => {
  const suggested = { subtopics: ['Cost', 'Wildlife', 'Grid', 'Jobs'].map(label => ({ label, description: `${label}.`, tensions: ['x'] })) };

  it('shows a stored suggestion with nothing ticked, and saves what the person chose', async () => {
    const p = props();
    h.run.mockResolvedValue(done({}));
    await act(async () => { render(<SubtopicStep flow={flow({ '2': { state: 'in_progress', calls: 1, costUsd: 0.02, draft: { schemaVersion: 1, suggested: { result: suggested } } } })} {...p} />); });
    expect(screen.getAllByRole('checkbox').every(box => !(box as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByRole('button', { name: 'Approve and continue' })).toBeDisabled();
    for (const name of ['Cost', 'Wildlife', 'Grid']) fireEvent.click(screen.getByRole('checkbox', { name: `Choose ${name}` }));
    expect(screen.getByText(/3 chosen \(5 to 8 works well\)\. Fewer than 5/)).toBeInTheDocument();
    await press('Approve and continue');
    expect(h.run.mock.calls[0]![0]).toMatchObject({ command: 'Set-TopicSubtopic', params: { Subtopic: [{ label: 'Cost', description: 'Cost.', tensions: ['x'] }, { label: 'Wildlife' }, { label: 'Grid' }] } });
    expect(p.onSaved).toHaveBeenCalledWith(true);
  });

  it('shows what was saved, ticked, and keeps each id through a rename', async () => {
    h.subtopics.mockResolvedValue({ state: 'ok', subtopics: { schemaVersion: 1, subtopics: ['cost', 'fish', 'grid'].map(id => ({ id, label: id, description: id, tensions: [] })) } });
    h.run.mockResolvedValue(done({}));
    await act(async () => { render(<SubtopicStep flow={flow()} {...props()} />); });
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Sub-topic name' })[0]!, { target: { value: 'Price' } });
    await press('Approve and continue');
    expect(h.run.mock.calls[0]![0].params.Subtopic.map((s: { id: string; label: string }) => [s.id, s.label])).toEqual([['cost', 'Price'], ['fish', 'fish'], ['grid', 'grid']]);
  });

  it('fills the scope that was saved and says when a saved file cannot be read', async () => {
    h.scope.mockResolvedValue({ state: 'ok', scope: { schemaVersion: 1, in: ['The estuary', 'The grid'], out: [], tensions: [] } });
    await act(async () => { render(<FrameStep flow={flow()} {...props()} />); });
    expect(screen.getByRole('textbox', { name: /In scope/ })).toHaveValue('The estuary\nThe grid');
    cleanup();
    h.subtopics.mockResolvedValue({ state: 'invalid', problem: 'subtopics.json is damaged.' });
    await act(async () => { render(<SubtopicStep flow={flow()} {...props()} />); });
    expect(screen.getByRole('alert')).toHaveTextContent('subtopics.json is damaged.');
  });

  it('keeps the chosen and added rows when asked to suggest again', async () => {
    h.run.mockResolvedValue(done(suggested));
    await act(async () => { render(<SubtopicStep flow={flow()} {...props()} />); });
    type(/Add your own/, 'Fishing');
    await press('Add');
    await press('Suggest again');
    expect(screen.getByRole('checkbox', { name: 'Choose Fishing' })).toBeChecked();
    expect(screen.getAllByRole('checkbox')).toHaveLength(5);
  });

  it('asks for a description before a sub-topic added by hand is approved (t/3461)', async () => {
    h.run.mockResolvedValue(done({}));
    await act(async () => { render(<SubtopicStep flow={flow()} {...props()} />); });
    for (const name of ['Sleep', 'Grades', 'Transport']) { type(/Add your own/, name); await press('Add'); }
    expect(screen.getByRole('button', { name: 'Approve and continue' })).toBeDisabled();
    // The whole line: the count advice ends in its own full stop (Tech Lead, p/10#2241).
    const line = () => screen.getByText(/chosen \(5 to 8/).textContent;
    expect(line()).toBe('3 chosen (5 to 8 works well). Fewer than 5 may leave gaps. Add a description to: Sleep, Grades, Transport.');
    for (const name of ['Sport', 'Clubs']) { type(/Add your own/, name); await press('Add'); }
    expect(line()).toBe('5 chosen (5 to 8 works well). Add a description to: Sleep, Grades, Transport, Sport, Clubs.');
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Sub-topic name' })[4]!, { target: { value: '' } });
    expect(line()).toBe('5 chosen (5 to 8 works well). Add a description to: Sleep, Grades, Transport, Sport, an unnamed sub-topic.');
    for (const name of ['Sport', 'Clubs']) fireEvent.click(screen.getByRole('checkbox', { name: name === 'Clubs' ? 'Choose' : `Choose ${name}` }));
    for (const name of ['Sleep', 'Grades', 'Transport']) type(new RegExp(`Description of ${name}`), `About ${name}.`);
    await press('Approve and continue');
    expect(h.run.mock.calls[0]![0].params.Subtopic.map((t: { description: string }) => t.description)).toEqual(['About Sleep.', 'About Grades.', 'About Transport.']);
  });

  it('blocks below 3 and above 15 only', () => {
    expect([2, 3, 5, 9, 16].map(n => subtopicCountNote(n)?.blocks ?? false)).toEqual([true, false, false, false, true]);
  });
});

describe('leaving a step (t/3334)', () => {
  it('keeps what was typed through Save-TopicDraft, with the stored suggestion, and shows it again', async () => {
    const p = props();
    h.run.mockResolvedValue(done({}));
    const stored = { schemaVersion: 1, suggested: { result: { topicId: 'tidal-power' } } };
    await act(async () => { render(<FrameStep flow={flow({ '1': { state: 'in_progress', calls: 1, costUsd: 0, draft: stored, draftUpdatedAt: 'then' } })} {...p} />); });
    type(/The issue/, 'Half a thought');
    await press('Leave and continue later');
    const sent = h.run.mock.calls[0]![0];
    expect(sent).toMatchObject({ command: 'Save-TopicDraft', params: { Stage: 1, DraftUpdatedAt: 'then', Draft: { schemaVersion: 1, suggested: stored.suggested, typed: { issue: 'Half a thought' } } } });
    expect(p.onLeave).toHaveBeenCalled();
    cleanup();
    await act(async () => { render(<FrameStep flow={flow({ '1': { state: 'in_progress', calls: 1, costUsd: 0, draft: sent.params.Draft } })} {...props()} />); });
    expect(screen.getByRole('textbox', { name: /The issue/ })).toHaveValue('Half a thought');
  });

  it('stays and says so when the save fails', async () => {
    const p = props();
    h.run.mockResolvedValue({ ...done({}), status: 'Failed', error: { code: 'Busy', goal: 'g', problem: 'Stage 2 is running.', location: 'l', nextSteps: [] } });
    await act(async () => { render(<SubtopicStep flow={flow()} {...p} />); });
    type(/Add your own/, 'Fishing');
    await press('Add');
    await press('Leave and continue later');
    expect(screen.getByRole('alert')).toHaveTextContent('Stage 2 is running.');
    expect(p.onLeave).not.toHaveBeenCalled();
    await press('Leave without saving');
    expect(p.onLeave).toHaveBeenCalled();
  });

  it('a step left while its command runs still shows it, and takes the result', async () => {
    let finish: (value: unknown) => void = () => {};
    h.run.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await act(async () => { render(<SubtopicStep flow={flow()} {...props()} />); });
    await press('Suggest sub-topics');
    cleanup();
    await act(async () => { render(<SubtopicStep flow={flow()} {...props()} />); });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    await act(async () => { finish(done({ subtopics: [{ label: 'Cost', description: 'c', tensions: [] }] })); });
    expect(screen.getByRole('checkbox', { name: 'Choose Cost' })).not.toBeChecked();
  });
});

describe('leaving a step and coming back (t/3341)', () => {
  const suggested = { subtopics: ['Cost', 'Wildlife', 'Grid'].map(label => ({ label, description: `${label}.`, tensions: [] })) };
  const names = () => screen.getAllByRole('textbox', { name: 'Sub-topic name' }).map(el => (el as HTMLInputElement).value);
  const back = () => press('Leave and continue later');
  const failed = (problem: string) => ({ command: 'x', status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [], error: { code: 'Internal', goal: 'g', problem, location: 'l', nextSteps: [] } });

  it('a finished suggestion is applied once: a renamed one does not come back under its old name', async () => {
    h.run.mockImplementation(async ({ command }: { command: string }) => done(command === 'Find-TopicSubtopic' ? suggested : {}));
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<SubtopicStep flow={flow()} {...props()} />); });
    await press('Suggest sub-topics');
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Sub-topic name' })[0]!, { target: { value: 'Price' } });
    view.unmount();
    const typed = ['Price', 'Wildlife', 'Grid'].map(label => ({ label, description: '', tensions: [], chosen: false }));
    await act(async () => { render(<SubtopicStep flow={flow({ '2': { state: 'in_progress', calls: 1, costUsd: 0, draft: { schemaVersion: 1, typed } } })} {...props()} />); });
    expect(names()).toEqual(['Price', 'Wildlife', 'Grid']);
  });

  it('a new suggestion is saved on the way out even with no further edit, and the flow is re-read', async () => {
    const p = props();
    h.run.mockImplementation(async ({ command }: { command: string }) => done(command === 'Find-TopicSubtopic' ? suggested : {}));
    await act(async () => { render(<SubtopicStep flow={flow()} {...p} />); });
    await press('Suggest sub-topics');
    p.onSaved.mockClear();
    await back();
    expect(h.run.mock.calls[1]![0]).toMatchObject({ command: 'Save-TopicDraft', params: { Draft: { typed: [{ label: 'Cost' }, { label: 'Wildlife' }, { label: 'Grid' }] } } });
    expect(p.onSaved).toHaveBeenCalledWith(false);
    expect(p.onLeave).toHaveBeenCalled();
  });

  it('shows what was typed since an approval', async () => {
    const typed = [{ id: 'cost', label: 'Price', description: '', tensions: [], chosen: true }];
    await act(async () => { render(<SubtopicStep flow={flow({ '2': { state: 'approved', calls: 0, costUsd: 0, draft: { schemaVersion: 1, typed } } })} {...props()} />); });
    expect(names()).toEqual(['Price']);
  });

  it('"Leave without saving" goes to the step the person picked', async () => {
    const p = props();
    h.run.mockResolvedValue(failed('disk full'));
    await act(async () => { render(<SubtopicStep flow={flow({ '1': { state: 'approved', calls: 0, costUsd: 0 } })} {...p} />); });
    type(/Add your own/, 'Fish');
    await press('Add');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /approved/i })); });
    await press('Leave without saving');
    expect(p.onOpenStep).toHaveBeenCalledWith('1');
    expect(p.onLeave).not.toHaveBeenCalled();
  });

  it('a failed approval message is gone after an edit, and does not return', async () => {
    h.run.mockResolvedValue(failed('the save was refused'));
    const typed = ['a', 'b', 'c'].map(label => ({ label, description: label, tensions: [], chosen: true }));
    await act(async () => { render(<SubtopicStep flow={flow({ '2': { state: 'in_progress', calls: 0, costUsd: 0, draft: { schemaVersion: 1, typed } } })} {...props()} />); });
    await press('Approve and continue');
    expect(screen.getByText(/the save was refused/)).toBeInTheDocument();
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Sub-topic name' })[0]!, { target: { value: 'z' } });
    expect(screen.queryByText(/the save was refused/)).toBeNull();
  });
});
