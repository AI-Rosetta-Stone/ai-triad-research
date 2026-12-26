// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 step 3: proposed perspectives are editable cards, and approving sends what Set-TopicCamp takes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import type { SetupFlow } from './setupTypes';

const h = vi.hoisted(() => ({ run: vi.fn(), subtopics: vi.fn(), camps: vi.fn() }));
vi.mock('@bridge', () => ({ api: { setTopicDraftWaiting: () => {}, runTopicCommand: h.run, cancelTopicCommand: vi.fn(), onTopicCommandProgress: () => () => {}, readTopicSetupSubtopics: h.subtopics, readTopicSetupCamps: h.camps } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { CampStep } from './CampStep';
import { __resetTopicRunsForTests } from './useTopicStep';

const done = (result: unknown) => ({ command: 'x', status: 'Completed', calls: 2, costUsd: 0.03, done: [], remaining: [], result });
const camp = (key: string, label: string, role: string) => ({ key, prefix: key.slice(0, 3), label, role, description: `${label} holds this.`, proponents: ['utilities', 'towns'] });
const suggested = {
  camps: { camps: [camp('builders', 'Builders', 'for'), camp('keepers', 'Keepers', 'against')], subjectLike: [{ campKey: 'keepers', reason: 'x' }] },
  contrast: { contrast: [{ subtopic: 'cost', views: [{ campKey: 'builders', paragraph: 'Spend now.' }, { campKey: 'keepers', paragraph: 'Spend later.' }] }] },
};
const flow = (stage: object = { state: 'in_progress', calls: 2, costUsd: 0.03, draft: { schemaVersion: 1, suggested } }) =>
  ({ schemaVersion: 1, revision: 1, budgetUsd: 5, flagged: [], stages: { '3': stage } }) as unknown as SetupFlow;
const props = () => ({ onOpenStep: vi.fn(), onLeave: vi.fn(), onSaved: vi.fn(), onOpenSettings: vi.fn() });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const approveButton = () => screen.getByRole('button', { name: 'Approve and continue' });
const answer = () => { for (const radio of screen.getAllByRole('radio', { name: 'Yes' })) fireEvent.click(radio); };
const show = async (f: SetupFlow, p = props()) => { await act(async () => { render(<CampStep flow={f} {...p} />); }); return p; };

beforeEach(() => {
  __resetTopicRunsForTests();
  h.run.mockReset();
  h.run.mockResolvedValue(done({}));
  h.camps.mockResolvedValue({ state: 'absent' });
  h.subtopics.mockResolvedValue({ state: 'ok', subtopics: { schemaVersion: 1, subtopics: [{ id: 'cost', label: 'Cost', description: '', tensions: [] }, { id: 'wildlife', label: 'Wildlife', description: '', tensions: [] }] } });
});
afterEach(cleanup);

describe('step 3, perspectives', () => {
  it('shows the proposal as cards with the first pair, no key texts, and the subject note', async () => {
    await show(flow());
    expect((screen.getAllByRole('textbox', { name: 'Name' })[0] as HTMLInputElement).value).toBe('Builders');
    expect(screen.getByText('Argues against')).toBeInTheDocument();
    expect(screen.getAllByText('None yet')).toHaveLength(2);
    expect(screen.getByText(/This reads like a subject/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cost' })).toBeInTheDocument();
    expect(screen.getByText('Spend later.')).toBeInTheDocument();
  });

  it('needs both answers, then sends the edited camps to Set-TopicCamp', async () => {
    const p = await show(flow());
    expect(approveButton()).toBeDisabled();
    expect(screen.getByText('Answer the two questions.')).toBeInTheDocument();
    answer();
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Name' })[0]!, { target: { value: 'Grid builders' } });
    await press('Add a text to Grid builders');
    fireEvent.change(screen.getByRole('textbox', { name: 'Key text 1 of Grid builders' }), { target: { value: 'A report I know' } });
    await press('Approve and continue');
    expect(h.run.mock.calls[0]![0]).toMatchObject({
      command: 'Set-TopicCamp',
      params: {
        PolicyActions: true, FactCheck: true,
        Camp: [
          { key: 'builders', prefix: 'bui', label: 'Grid builders', role: 'for', slot: 'orange', proponents: ['utilities', 'towns'], keyTexts: [{ title: 'A report I know' }] },
          { key: 'keepers', label: 'Keepers', slot: 'blue', keyTexts: [] },
        ],
      },
    });
    expect(p.onSaved).toHaveBeenCalledWith(true);
  });

  it('suggests when there is nothing yet, and runs another pair for the chosen sub-topics', async () => {
    h.run.mockResolvedValueOnce(done({ camps: suggested.camps.camps, contrast: [] }));
    await show(flow({ state: 'not_started', calls: 0, costUsd: 0 }));
    await press('Suggest perspectives');
    expect(screen.getAllByRole('textbox', { name: 'Name' })).toHaveLength(2);
    fireEvent.change(screen.getByRole('combobox', { name: 'First sub-topic' }), { target: { value: 'cost' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Second sub-topic' }), { target: { value: 'wildlife' } });
    await press('Show another pair');
    expect(h.run.mock.calls[1]![0]).toMatchObject({ command: 'Find-TopicCamp', params: { ContrastSubtopic: ['cost', 'wildlife'] } });
  });

  it('shows the approved perspectives, with their answers and key texts, and no suggest button', async () => {
    h.camps.mockResolvedValue({ state: 'ok', policyActions: false, empiricalFactCheck: true, camps: [
      { ...camp('builders', 'Builders', 'for'), slot: 'rose', keyTexts: [{ title: 'Known book', author: 'A. Writer' }] },
      { ...camp('keepers', 'Keepers', 'against'), keyTexts: [] },
    ] });
    await show(flow({ state: 'approved', calls: 2, costUsd: 0.03, approved: { by: 'me', at: '2026-12-25T00:00:00Z' } }));
    expect(screen.queryByRole('button', { name: 'Suggest perspectives' })).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Key text 1 of Builders' }) as HTMLInputElement).value).toBe('Known book');
    expect((screen.getByRole('combobox', { name: 'Symbol of Builders' }) as HTMLSelectElement).value).toBe('rose');
    await press('Approve and continue');
    expect(h.run.mock.calls[0]![0]).toMatchObject({ command: 'Set-TopicCamp', params: { PolicyActions: false, FactCheck: true, Camp: [{ keyTexts: [{ title: 'Known book', author: 'A. Writer' }] }, { key: 'keepers' }] } });
  });

  it('keeps what was typed when the person leaves', async () => {
    const p = await show(flow());
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Name' })[1]!, { target: { value: 'Wardens' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Leave/ })); });
    expect(h.run.mock.calls[0]![0]).toMatchObject({ command: 'Save-TopicDraft', params: { Stage: 3, Draft: { suggested, typed: { camps: [{ label: 'Builders' }, { label: 'Wardens' }] } } } });
    expect(p.onLeave).toHaveBeenCalled();
  });
});
