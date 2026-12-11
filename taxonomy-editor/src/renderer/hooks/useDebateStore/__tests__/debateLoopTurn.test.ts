// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1874 mutation-gate pins for slices/debateLoopTurn.ts (RefactorerComplex, t/1874#2): the taxonomy block text, its
// inputs (commitments default, speaker claims, established points) and the target selection handed to the prompt.
// Import the harness FIRST.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { debateResponsePrompt } from '../../../prompts/debate';
import { formatCommitments, formatEstablishedPoints } from '../../../prompts/argumentNetwork';
import { formatRecentTranscript } from '@lib/debate/helpers';
import { formatTaxonomyContext } from '../../../utils/taxonomyContext';

vi.mock('../shared/taxonomyContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/taxonomyContext')>()),
  formatDebaterEdgeContext: vi.fn().mockReturnValue('|EDGE'),
}));

type Debate = ReturnType<typeof useDebateStore.getState>['activeDebate'];

const povResponse = (statement: string) => JSON.stringify({ statement, taxonomy_refs: [], policy_refs: [], my_claims: [] });

function setup(overrides: Record<string, unknown> = {}) {
  const session = makeSession({
    phase: 'debate',
    active_povers: ['accelerationist', 'safetyist'],
    transcript: [{ id: 'e0', timestamp: 't', type: 'system', speaker: 'system', content: 'Debate started', taxonomy_refs: [] }],
    ...overrides,
  });
  useDebateStore.setState({ activeDebate: session as unknown as Debate, activeDebateId: session.id });
}
const diag = (speaker: string) => {
  const s = useDebateStore.getState().activeDebate!;
  const stmt = s.transcript.find((e) => e.type === 'statement' && e.speaker === speaker)!;
  return s.diagnostics!.entries[stmt.id];
};

beforeEach(() => {
  vi.mocked(formatTaxonomyContext).mockReturnValue('TAX');
  vi.mocked(formatCommitments).mockReturnValue('|COMMIT');
  vi.mocked(formatEstablishedPoints).mockReturnValue('|EST');
  mockApi.generateText.mockResolvedValue({ text: povResponse('Ok.') });
});

describe('debateLoopTurn taxonomy block (t/1874 mutation pins)', () => {
  it('concatenates context + commitments + established points + edge context, in that order, and records the parts', async () => {
    setup({ active_povers: ['accelerationist'] });
    await useDebateStore.getState().askQuestion('Why?');
    const entry = diag('accelerationist');
    expect(entry.taxonomy_context).toBe('TAX|COMMIT|EST|EDGE');
    expect(entry.commitment_context).toBe('|COMMIT');
    expect(vi.mocked(debateResponsePrompt).mock.calls.at(-1)![4]).toBe('TAX|COMMIT|EST|EDGE');
  });

  it('an empty commitment block is recorded as undefined, not an empty string', async () => {
    vi.mocked(formatCommitments).mockReturnValue('');
    setup({ active_povers: ['accelerationist'] });
    await useDebateStore.getState().askQuestion('Why?');
    expect(diag('accelerationist').commitment_context).toBeUndefined();
  });

  it('with no stored commitments the speaker gets the empty default and no claims', async () => {
    setup({ active_povers: ['accelerationist'] });
    await useDebateStore.getState().askQuestion('Why?');
    expect(vi.mocked(formatCommitments).mock.calls.at(-1)).toEqual([{ asserted: [], conceded: [], challenged: [] }, []]);
  });

  it("with stored commitments it passes that speaker's own commitments and only that speaker's claims", async () => {
    const mine = { asserted: ['a1'], conceded: [], challenged: ['c1'] };
    const nodes = [
      { id: 'AN-1', text: 'mine', speaker: 'accelerationist' },
      { id: 'AN-2', text: 'theirs', speaker: 'safetyist' },
    ];
    setup({
      active_povers: ['accelerationist'],
      commitments: { accelerationist: mine, safetyist: { asserted: ['s'], conceded: [], challenged: [] } },
      argument_network: { nodes, edges: [] },
    });
    await useDebateStore.getState().askQuestion('Why?');
    const [commitments, claims] = vi.mocked(formatCommitments).mock.calls.at(-1)!;
    expect(commitments).toEqual(mine);
    expect((claims as Array<{ id: string }>).map((n) => n.id)).toEqual(['AN-1']);
  });

  it('established points get every node with the speaker label, the pover label and a cap of 10', async () => {
    const nodes = [
      { id: 'AN-1', text: 'one', speaker: 'accelerationist' },
      { id: 'AN-2', text: 'two', speaker: 'safetyist' },
      { id: 'AN-3', text: 'three', speaker: 'mystery' },
    ];
    setup({ active_povers: ['accelerationist'], argument_network: { nodes, edges: [] } });
    await useDebateStore.getState().askQuestion('Why?');
    const [all, label, cap] = vi.mocked(formatEstablishedPoints).mock.calls.at(-1)!;
    expect(all).toEqual([
      { id: 'AN-1', text: 'one', speaker: 'Accelerationist' },
      { id: 'AN-2', text: 'two', speaker: 'Safetyist' },
      { id: 'AN-3', text: 'three', speaker: 'mystery' },
    ]);
    expect(label).toBe('Accelerationist');
    expect(cap).toBe(10);
  });

  it('with no argument network the established points get an empty list', async () => {
    setup({ active_povers: ['accelerationist'], argument_network: undefined });
    await useDebateStore.getState().askQuestion('Why?');
    expect(vi.mocked(formatEstablishedPoints).mock.calls.at(-1)![0]).toEqual([]);
  });
});

describe('debateLoopTurn addressing handed to the prompt (t/1874 mutation pins)', () => {
  const addressings = () => vi.mocked(debateResponsePrompt).mock.calls.map((c) => c[7]);

  it('an untargeted question addresses every response prompt to "all"', async () => {
    setup();
    vi.mocked(debateResponsePrompt).mockClear();
    await useDebateStore.getState().askQuestion('Why?');
    expect(addressings()).toEqual(['all', 'all']);
  });

  it('a single @mention addresses the prompt to that pover id', async () => {
    setup();
    vi.mocked(debateResponsePrompt).mockClear();
    await useDebateStore.getState().askQuestion('@Safetyist Why?');
    expect(addressings()).toEqual(['safetyist']);
  });

  it('two @mentions address each prompt to the pover answering it', async () => {
    setup();
    vi.mocked(debateResponsePrompt).mockClear();
    await useDebateStore.getState().askQuestion('@Accelerationist @Safetyist Why?');
    expect(addressings()).toEqual(['accelerationist', 'safetyist']);
  });
});

describe('debateLoopTurn transcript windows (t/1874 mutation pins)', () => {
  it('the relevance query sees the last 4 entries and the response prompt the last 8', async () => {
    setup({ active_povers: ['accelerationist'] });
    vi.mocked(formatRecentTranscript).mockClear();
    await useDebateStore.getState().askQuestion('Why?');
    const counts = vi.mocked(formatRecentTranscript).mock.calls.map((c) => c[1]);
    expect(counts).toContain(4);
    expect(counts).toContain(8);
  });
});
