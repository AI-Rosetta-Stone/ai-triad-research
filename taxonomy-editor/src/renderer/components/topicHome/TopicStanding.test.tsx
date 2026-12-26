// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ runTopicCommand: vi.fn(), readTopicSetupCamps: vi.fn(), readTopicSetupSubtopics: vi.fn() }));
vi.mock('@bridge', () => ({ api: bridge }));
const setActiveTab = vi.fn();
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (select: (s: unknown) => unknown) => select({ setActiveTab }) }));

const open = vi.hoisted(() => ({ id: 'energy', manifest: { topic: { name: 'AI Triad', issue: 'Advanced AI' } } }));
vi.mock('../../topic/TopicProvider', () => ({ useTopic: () => open }));
vi.mock('@lib/debate/seatInfo', () => ({ isBuiltinTopic: (t: { id: string }) => t.id === 'ai' }));

const marks = vi.hoisted(() => ({ kind: 'marks' }));
vi.mock('../sourceMark/useSourceMarks', () => ({ useSourceMarks: () => marks }));

import { resetStandingForTests } from './standingData';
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
  resetStandingForTests();
  marks.kind = 'marks';
  open.id = 'energy';
  bridge.runTopicCommand.mockImplementation(async ({ command, params }: { command: string; params: { CheckIndex?: boolean } }) =>
    answer(command !== 'Get-TopicStatus' ? CELLS : params.CheckIndex ? { ...STATUS, measures: { ...STATUS.measures, indexCurrent: false } } : STATUS));
  bridge.readTopicSetupCamps.mockResolvedValue({ state: 'ok', camps: [{ key: 'grower', label: 'Grower' }] });
  bridge.readTopicSetupSubtopics.mockResolvedValue({ state: 'ok', subtopics: { subtopics: [{ id: 'grid', label: 'The grid' }] } });
});
afterEach(cleanup);

describe('TopicStanding (t/3195)', () => {
  it('shows the next step in the command\'s words, the measures and the grid', async () => {
    render(<TopicStanding />);
    await screen.findByText('886 of 1,061');
    expect(screen.queryByRole('heading', { name: /Energy policy/ })).toBeNull(); // the page's own headline names the topic
    expect(screen.getByText('No perspective has starting points yet.')).toBeTruthy();
    expect(screen.getByText('886 of 1,061')).toBeTruthy();
    expect(screen.getByText('83.5%')).toBeTruthy();
    expect(screen.getByText('1 node is not in the source index yet, so it is not counted here.')).toBeTruthy();
    expect(await screen.findByText(/Documents were summarised since/)).toBeTruthy();
    expect(screen.getByRole('rowheader', { name: 'Grower' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'The grid' })).toBeTruthy();
    expect(screen.getAllByRole('cell').map(cell => cell.textContent)).toContain('4 documents, thin3 sourced');
    expect(screen.getByRole('region', { name: /scrolls sideways/ }).tabIndex).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'See the 175 nodes' }));
    expect(setActiveTab).toHaveBeenCalledWith('without-evidence');
  });

  it('leaves the next step to the Continue card while the topic is in setup', async () => {
    render(<TopicStanding inSetup />);
    await screen.findByText('886 of 1,061');
    expect(screen.queryByText('Next step')).toBeNull();
    expect(screen.queryByRole('heading', { name: /Energy policy/ })).toBeNull();
  });

  it('titles documents work, and says there is no budget', async () => {
    const real = { ...STATUS, budgetUsd: 0, spentUsd: 0, nextAction: { command: 'Get-IngestionPriority', stage: 6, reason: 'Grow one category.' } };
    bridge.runTopicCommand.mockImplementation(async ({ command }: { command: string }) => answer(command === 'Get-TopicStatus' ? real : []));
    render(<TopicStanding />);
    expect(await screen.findByText('886 of 1,061')).toBeTruthy();
    expect(screen.getByText('No budget set')).toBeTruthy();
    expect(screen.getByText('Grow one category.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Add documents' })).toBeTruthy();
  });

  it('titles the AI topic, whose headline does not name it', async () => {
    open.id = 'ai';
    render(<TopicStanding />);
    await screen.findByText('886 of 1,061');
    expect(screen.getByRole('heading', { level: 2, name: /Built in/ }).textContent).toBe('Energy policy Built in');
  });

  it('offers no list where source marks are off', async () => {
    marks.kind = 'none';
    render(<TopicStanding />);
    await screen.findByText('886 of 1,061');
    expect(screen.queryByRole('button', { name: /^See the/ })).toBeNull();
  });

  it('holds the place while reading, then says it could not', async () => {
    bridge.runTopicCommand.mockResolvedValue({ status: 'Failed', error: { problem: 'No topic is open.' } });
    render(<TopicStanding />);
    expect(screen.getByRole('status').textContent).toBe("Reading the topic's figures…");
    expect(screen.getByText('Documents')).toBeTruthy();
    expect(screen.getByText('Next step')).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull(); // the page's headline names the topic
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe("The topic's figures could not be read."));
    expect(screen.queryByText('Documents')).toBeNull();
  });

  it('holds the AI topic\'s header too', () => {
    open.id = 'ai';
    bridge.runTopicCommand.mockReturnValue(new Promise(() => {}));
    render(<TopicStanding />);
    expect(screen.getByRole('heading', { level: 2, name: /AI Triad/ })).toBeTruthy();
    expect(screen.getByText('Next step')).toBeTruthy();
  });

  it('draws the last answer at once on return', async () => {
    const first = render(<TopicStanding />);
    await screen.findByText('886 of 1,061');
    first.unmount();
    bridge.runTopicCommand.mockReturnValue(new Promise(() => {}));
    render(<TopicStanding />);
    expect(screen.getByText('886 of 1,061')).toBeTruthy();
  });

  it('shares a run already going', () => {
    bridge.runTopicCommand.mockReturnValue(new Promise(() => {}));
    render(<TopicStanding />).unmount();
    render(<TopicStanding />);
    expect(bridge.runTopicCommand).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ command: 'Approve-StageDraft', stage: 4, reason: 'Step 4 is not approved yet.' }, 'Step 4: Starting points', 'Step 4 is not approved yet.'],
    [{ command: 'Approve-TaxonomyProposal', stage: 6, reason: 'Review the 3 items waiting for a decision.' }, 'Review what is waiting', 'Review the 3 items waiting for a decision.'],
    [{ command: 'Get-IngestionPriority', stage: 7, reason: 'The perspectives have not been reviewed yet.' }, 'Review the perspectives', 'The perspectives have not been reviewed yet.'],
    [{ command: 'Show-TopicDebate', stage: 8, reason: 'No debate yet.' }, 'Debate the topic', 'No debate yet.'],
    [{ command: 'Test-TopicSharing', stage: 9, reason: 'The topic has not been checked for sharing yet.' }, 'Check the topic for sharing', 'The topic has not been checked for sharing yet.'],
  ])('words the next step %#', async (nextAction, title, reason) => {
    bridge.runTopicCommand.mockImplementation(async ({ command }: { command: string }) => answer(command === 'Get-TopicStatus' ? { ...STATUS, nextAction } : []));
    render(<TopicStanding />);
    const heading = await screen.findByRole('heading', { level: 2, name: title });
    expect(heading.nextElementSibling?.textContent ?? null).toBe(reason);
  });
});
