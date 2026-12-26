// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ runTopicCommand: vi.fn(), readTopicSetupCamps: vi.fn(), readTopicSetupSubtopics: vi.fn() }));
vi.mock('@bridge', () => ({ api: bridge }));
const setActiveTab = vi.fn();
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (select: (s: unknown) => unknown) => select({ setActiveTab }) }));

vi.mock('../../topic/TopicProvider', () => ({ useTopic: () => ({ id: 'energy' }) }));
vi.mock('@lib/debate/seatInfo', () => ({ isBuiltinTopic: (t: { id: string }) => t.id === 'ai' }));

const marks = vi.hoisted(() => ({ kind: 'marks' }));
vi.mock('../sourceMark/useSourceMarks', () => ({ useSourceMarks: () => marks }));

import { TopicStanding } from './TopicStanding';

const STATUS = {
  state: 'Ready', name: 'Energy policy', issue: 'How should a country change its energy?', budgetUsd: 5, spentUsd: 0.5, stages: [], flagged: [],
  measures: { evidenced: 886, citedNotEvidenced: 60, noSource: 115, nodesNotIndexed: 1, indexCurrent: null, documents: 7, awaitingReview: 2 },
  nextAction: { command: 'New-TopicSeed', stage: '4', reason: 'No perspective has starting points yet.' },
};
const CELLS = [{ Camp: 'grower', Subtopic: 'grid', Documents: 4, Nodes: 9, SourcedNodes: 3 }, { Camp: 'grower', Subtopic: 'unassigned', Documents: 0, Nodes: 1, SourcedNodes: 0 }];
const answer = (result: unknown) => ({ status: 'Completed', result });

beforeEach(() => {
  vi.resetAllMocks();
  marks.kind = 'marks';
  bridge.runTopicCommand.mockImplementation(async ({ command, params }: { command: string; params: { CheckIndex?: boolean } }) =>
    answer(command !== 'Get-TopicStatus' ? CELLS : params.CheckIndex ? { ...STATUS, measures: { ...STATUS.measures, indexCurrent: false } } : STATUS));
  bridge.readTopicSetupCamps.mockResolvedValue({ state: 'ok', camps: [{ key: 'grower', label: 'Grower' }] });
  bridge.readTopicSetupSubtopics.mockResolvedValue({ state: 'ok', subtopics: { subtopics: [{ id: 'grid', label: 'The grid' }] } });
});
afterEach(cleanup);

describe('TopicStanding (t/3195)', () => {
  it('shows the next step in the command\'s words, the measures and the grid', async () => {
    render(<TopicStanding />);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Energy policy Ready');
    expect(screen.getByText('No perspective has starting points yet.')).toBeTruthy();
    expect(screen.getByText('886 of 1,061')).toBeTruthy();
    expect(screen.getByText('83.5%')).toBeTruthy();
    expect(screen.getByText('1 node is not in the source index yet, so it is not counted here.')).toBeTruthy();
    expect(await screen.findByText(/Documents were summarised since/)).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Grower' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'The grid' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'thin, 4 documents' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See the 175 nodes' }));
    expect(setActiveTab).toHaveBeenCalledWith('without-evidence');
  });

  it('leaves the next step to the Continue card while the topic is in setup', async () => {
    render(<TopicStanding inSetup />);
    await screen.findByText('886 of 1,061');
    expect(screen.queryByText('Next step')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });

  it('reads the capitals PowerShell answers with', async () => {
    const real = { State: 'Ready', Name: 'Energy policy', BudgetUsd: 0, SpentUsd: 0, Stages: [], Flagged: [],
      Measures: { Evidenced: 903, CitedNotEvidenced: 0, NoSource: 158, NodesNotIndexed: 0, IndexCurrent: true, Documents: 979, AwaitingReview: 0 },
      NextAction: { command: 'Get-IngestionPriority', stage: 6, reason: 'Grow one category.' } };
    bridge.runTopicCommand.mockImplementation(async ({ command }: { command: string }) => answer(command === 'Get-TopicStatus' ? real : []));
    render(<TopicStanding />);
    expect(await screen.findByText('903 of 1,061')).toBeTruthy();
    expect(screen.getByText('No budget set')).toBeTruthy();
    expect(screen.getByText('979')).toBeTruthy();
    expect(screen.getByText('Grow one category.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Add documents' })).toBeTruthy();
  });

  it('repeats no title where the page shows it already', async () => {
    render(<TopicStanding titled={false} />);
    await screen.findByText('886 of 1,061');
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByText('Next step')).toBeTruthy();
  });

  it('offers no list where source marks are off', async () => {
    marks.kind = 'none';
    render(<TopicStanding />);
    await screen.findByText('886 of 1,061');
    expect(screen.queryByRole('button', { name: /^See the/ })).toBeNull();
  });

  it('draws nothing where the status cannot be read', async () => {
    bridge.runTopicCommand.mockResolvedValue({ status: 'Failed', error: { problem: 'No topic is open.' } });
    const { container } = render(<TopicStanding />);
    await waitFor(() => expect(bridge.runTopicCommand).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
