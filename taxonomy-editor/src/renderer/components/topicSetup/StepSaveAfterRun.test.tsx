// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3497: an edit made while a command runs is kept when the person leaves, beside what the run suggested.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import type { SetupFlow } from './setupTypes';

const h = vi.hoisted(() => ({ run: vi.fn(), flow: vi.fn(), waiting: vi.fn() }));
vi.mock('@bridge', () => ({ api: { runTopicCommand: h.run, cancelTopicCommand: vi.fn(), onTopicCommandProgress: () => () => {}, readTopicSetupScope: async () => ({ state: 'absent' }), readTopicSetupFlow: h.flow, setTopicDraftWaiting: h.waiting } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { FrameStep } from './FrameStep';
import { clearLostSave } from './lostSaves';
import { readSetupFlow } from './readSetupFlow';
import { __resetWaitingEditsForTests } from './waitingEdits';
import { __resetTopicRunsForTests } from './useTopicStep';

type Sent = { command: string; params: Record<string, unknown> };
const done = { command: 'x', status: 'Completed', calls: 1, costUsd: 0.02, done: [], remaining: [], result: {} };
const refused = { ...done, status: 'Failed', error: { code: 'Changed', goal: 'g', problem: 'The draft changed.', location: 'l', nextSteps: [] } };
const flow = (draftUpdatedAt: string, suggested: string) => ({
  schemaVersion: 1, revision: 1, budgetUsd: 5, flagged: [],
  stages: { '1': { state: 'in_progress', calls: 1, costUsd: 0, draftUpdatedAt, draft: { schemaVersion: 1, suggested: { result: { topicId: suggested } } } } },
}) as unknown as SetupFlow;
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

/** Step 1 with its wording check running, an edit made, and the person gone. Answers the check's end. */
async function leftDuringARun(saveAnswer: unknown) {
  const sent: Sent[] = [];
  let finish = () => {};
  h.run.mockImplementation((call: Sent) => {
    sent.push(call);
    if (call.command === 'Save-TopicDraft') return Promise.resolve(saveAnswer);
    return new Promise(end => { finish = () => end(done); });
  });
  const onSaved = vi.fn();
  const view = render(<FrameStep flow={flow('before', 'old-idea')} onOpenStep={vi.fn()} onLeave={vi.fn()} onSaved={onSaved} onOpenSettings={vi.fn()} />);
  await act(async () => {});
  fireEvent.change(screen.getByRole('textbox', { name: /The issue/ }), { target: { value: 'Tidal power?' } });
  await act(async () => {});
  await press('Check wording');
  fireEvent.change(screen.getByRole('textbox', { name: /The issue/ }), { target: { value: 'Tidal power, edited during the run?' } });
  await press('Leave and continue later');
  view.unmount();
  h.flow.mockResolvedValue({ state: 'ok', flow: flow('after', 'new-idea') });
  return { sent, onSaved, finish: () => act(async () => { finish(); }) };
}

beforeEach(() => {
  __resetTopicRunsForTests();
  clearLostSave('1');
  h.run.mockReset();
  h.flow.mockReset();
  h.waiting.mockReset();
  __resetWaitingEditsForTests();
});
afterEach(cleanup);

describe('leaving a step while its command runs (t/3497)', () => {
  it('saves the edit after the run, with the new suggestion and the new time', async () => {
    const run = await leftDuringARun(done);
    expect(run.sent.map(s => s.command)).toEqual(['Test-TopicIssue']);
    await run.finish();
    await vi.waitFor(() => expect(run.sent.map(s => s.command)).toEqual(['Test-TopicIssue', 'Save-TopicDraft']));
    expect(run.sent[1]!.params).toMatchObject({
      DraftUpdatedAt: 'after',
      Draft: { suggested: { result: { topicId: 'new-idea' } }, typed: { issue: 'Tidal power, edited during the run?' } },
    });
  });

  it('tells the app an edit is waiting until it is stored (t/3504)', async () => {
    const run = await leftDuringARun(done);
    expect(h.waiting.mock.calls).toEqual([[true]]);
    await run.finish();
    await vi.waitFor(() => expect(h.waiting.mock.calls).toEqual([[true], [false]]));
  });

  it('says on the next setup screen when that save fails', async () => {
    const run = await leftDuringARun(refused);
    await run.finish();
    await act(async () => { render(<FrameStep flow={flow('after', 'new-idea')} onOpenStep={vi.fn()} onLeave={vi.fn()} onSaved={vi.fn()} onOpenSettings={vi.fn()} />); });
    await vi.waitFor(() => expect(screen.getByText(/Your last changes in step 1 were not saved/)).toBeInTheDocument());
    await press('Dismiss');
    expect(screen.queryByText(/were not saved/)).not.toBeInTheDocument();
  });

  it('shows the held edit when the step is opened again before the run ends', async () => {
    const run = await leftDuringARun(done);
    await act(async () => { render(<FrameStep flow={flow('before', 'old-idea')} onOpenStep={vi.fn()} onLeave={vi.fn()} onSaved={vi.fn()} onOpenSettings={vi.fn()} />); });
    expect(screen.getByRole('textbox', { name: /The issue/ })).toHaveValue('Tidal power, edited during the run?');
    await run.finish();
  });
});

describe('coming back while the save is still writing (t/3514)', () => {
  it('reads the progress only once the save is done', async () => {
    let finish = () => {};
    h.run.mockImplementation(() => new Promise(end => { finish = () => end(done); }));
    h.flow.mockResolvedValue({ state: 'ok', flow: flow('after', 'new-idea') });
    const view = render(<FrameStep flow={flow('before', 'old-idea')} onOpenStep={vi.fn()} onLeave={vi.fn()} onSaved={vi.fn()} onOpenSettings={vi.fn()} />);
    await act(async () => {});
    fireEvent.change(screen.getByRole('textbox', { name: /The issue/ }), { target: { value: 'Tidal power, left at once?' } });
    view.unmount(); // the left rail
    await act(async () => {});
    const read = vi.fn();
    void readSetupFlow().then(read);
    await act(async () => {});
    expect(h.flow).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    expect(read).toHaveBeenCalledOnce();
  });
});
