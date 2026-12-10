// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Characterization of executeGapInjection (t/1574): written against the ORIGINAL function, before
// its complexity refactor, so the refactor is checked against recorded behaviour.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession } from './storeTestHarness';
import { executeGapInjection } from '../slices/debatePhaseSlice';
import { debateGenerateText } from '../shared/rateLimitRetry';
import { midDebateGapPrompt } from '../../../prompts/debate';
import { resetGapInjectionCount, _gapInjectionCount } from '../shared/diagnostics';
import { formatRecentTranscript } from '@lib/debate/helpers';

const mockRecords: Array<Record<string, unknown>> = [];
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (e: Record<string, unknown>) => { mockRecords.push(e); } }) }));
vi.mock('../shared/rateLimitRetry', () => ({ debateGenerateText: vi.fn() }));
vi.mock('../shared/modelConfig', () => ({ getConfiguredModel: () => 'gap-model', getSpeakerModel: () => 'speaker-model' }));
vi.mock('../shared/taxonomyContext', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getTaxonomyContext: (pov: string) => ({ povNodes: Array.from({ length: nodesPerPov }, (_, i) => ({ id: `${pov}-n${i + 1}`, label: `${pov} label`, category: pov === 'skeptic' ? undefined : 'Beliefs', description: 'd' })) }) };
});

let nodesPerPov = 1;
const gapArg = (n: number) => ({ gap_type: `type${n}`, argument: `arg${n}`, why_missing: `why${n}` });
const reply = (args: unknown) => ({ text: JSON.stringify({ gap_arguments: args }) });

function setup(over: { fresh?: boolean; existing?: unknown[] } = {}) {
  const debate = makeSession({
    id: 'dbg-1', topic: { final: 'The topic' },
    transcript: [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'safetyist', content: 'hi', taxonomy_refs: [] }],
    argument_network: { nodes: [{ id: 'a1', text: 'claim-one', taxonomy_refs: [] }, { id: 'a2', text: 'claim-two', taxonomy_refs: [] }], edges: [] },
    gap_injections: over.existing,
  } as never);
  let state: Record<string, unknown> = { activeDebate: over.fresh === false ? null : debate, gapInjections: [] };
  const get = () => state as never;
  const set = vi.fn((p: Record<string, unknown>) => { state = { ...state, ...p }; });
  const addEntry = vi.fn(() => 'entry-1');
  return { debate, get, set, addEntry, getState: () => state };
}

describe('executeGapInjection characterization (t/1574)', () => {
  beforeEach(() => { vi.clearAllMocks(); nodesPerPov = 1; mockRecords.length = 0; resetGapInjectionCount(); });

  it('no gap arguments: no entry, no count, no state change', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([]) as never);
    const s = setup();
    await executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    expect(s.addEntry).not.toHaveBeenCalled();
    expect(s.set).not.toHaveBeenCalled();
    expect(_gapInjectionCount).toBe(0);
    expect(mockRecords).toEqual([]);
  });

  it('unparseable AI text behaves like no gaps', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue({ text: 'not json at all' } as never);
    const s = setup();
    await executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    expect(s.addEntry).not.toHaveBeenCalled();
    expect(_gapInjectionCount).toBe(0);
  });

  it('a missing gap_arguments key behaves like no gaps', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue({ text: '{}' } as never);
    const s = setup();
    await executeGapInjection(s.debate, 'responsive', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    expect(s.addEntry).not.toHaveBeenCalled();
  });

  it('scheduled trigger with gaps: header, content, metadata, count, injection state, diagnostic, recorder', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([gapArg(1), gapArg(2)]) as never);
    const s = setup();
    await executeGapInjection(s.debate, 'scheduled', undefined, 3, s.get, s.set as never, s.addEntry as never, s.debate);
    expect(s.addEntry).toHaveBeenCalledTimes(1);
    const entry = (s.addEntry.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(entry.type).toBe('system');
    expect(entry.speaker).toBe('system');
    expect(entry.taxonomy_refs).toEqual([]);
    expect(entry.content).toBe('## Mid-Debate Gap Analysis\n\n**Gap 1 (type1):** arg1\n*Why missing:* why1\n\n**Gap 2 (type2):** arg2\n*Why missing:* why2');
    expect(entry.metadata).toEqual({ gap_analysis: true, gap_arguments: [gapArg(1), gapArg(2)], trigger: 'scheduled', focus_nodes: undefined });
    expect(_gapInjectionCount).toBe(1);
    const injection = { round: 3, arguments: [gapArg(1), gapArg(2)], transcript_entry_id: 'entry-1', responses: [], trigger: 'scheduled' };
    const st = s.getState() as { activeDebate: { gap_injections: unknown[]; diagnostics: { entries: Record<string, Record<string, unknown>> } }; gapInjections: unknown[] };
    expect(st.activeDebate.gap_injections).toEqual([injection]);
    expect(st.gapInjections).toEqual([injection]);
    expect(st.activeDebate.diagnostics.entries['entry-1']).toMatchObject({ prompt: 'mock-gap-prompt', raw_response: JSON.stringify({ gap_arguments: [gapArg(1), gapArg(2)] }), model: 'gap-model' });
    expect(mockRecords).toEqual([{
      type: 'state.change', debate_id: 'dbg-1', component: 'gap-injection', level: 'info', message: 'gap.scheduled',
      data: { round: 3, args: 2, focus: 0, total_injections: 1 },
    }]);
  });

  it('responsive trigger with focus nodes: header, focus ids in metadata, injection and recorder', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([gapArg(1)]) as never);
    const s = setup();
    const focus = [{ id: 'f1', label: 'L1', description: 'D1' }, { id: 'f2', label: 'L2', description: 'D2' }];
    await executeGapInjection(s.debate, 'responsive', focus, 4, s.get, s.set as never, s.addEntry as never, s.debate);
    const entry = (s.addEntry.mock.calls[0] as unknown[])[0] as { content: string; metadata: Record<string, unknown> };
    expect(entry.content.startsWith('## Responsive Gap Analysis\n\n')).toBe(true);
    expect(entry.metadata).toMatchObject({ trigger: 'responsive', focus_nodes: ['f1', 'f2'] });
    const st = s.getState() as { gapInjections: Array<Record<string, unknown>> };
    expect(st.gapInjections[0]).toMatchObject({ round: 4, trigger: 'responsive', focus_nodes: ['f1', 'f2'] });
    expect(mockRecords[0]).toMatchObject({ message: 'gap.responsive', data: { round: 4, args: 1, focus: 2, total_injections: 1 } });
  });

  it('an empty focus list still adds focus_nodes (empty) to the injection', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([gapArg(1)]) as never);
    const s = setup();
    await executeGapInjection(s.debate, 'responsive', [], 2, s.get, s.set as never, s.addEntry as never, s.debate);
    const st = s.getState() as { gapInjections: Array<Record<string, unknown>> };
    expect(st.gapInjections[0].focus_nodes).toEqual([]);
  });

  it('appends to injections already on the active debate', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([gapArg(1)]) as never);
    const prior = { round: 1, arguments: [], transcript_entry_id: 'old', responses: [], trigger: 'scheduled' };
    const s = setup({ existing: [prior] });
    await executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    const st = s.getState() as { gapInjections: unknown[] };
    expect(st.gapInjections).toHaveLength(2);
    expect(st.gapInjections[0]).toEqual(prior);
  });

  it('a debate cleared mid-run: entry and count still happen, no state set, no diagnostic', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([gapArg(1)]) as never);
    const s = setup({ fresh: false });
    await executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    expect(s.addEntry).toHaveBeenCalledTimes(1);
    expect(_gapInjectionCount).toBe(1);
    expect(s.set).not.toHaveBeenCalled();
    expect(mockRecords).toHaveLength(1);
  });

  it('prompt inputs: topic, transcript, 80-line summary cap in POV order with category fallback, argument texts, focus nodes', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([]) as never);
    const s = setup();
    const focus = [{ id: 'f1', label: 'L1', description: 'D1' }];
    await executeGapInjection(s.debate, 'responsive', focus, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    const args = vi.mocked(midDebateGapPrompt).mock.calls[0];
    expect(args[0]).toBe('The topic');
    expect(args[1]).toBe('mock-transcript');
    const lines = (args[2] as string).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines).toContain('[skeptic-n1] skeptic label (unknown) — skeptic');
    expect(lines.some(l => l.includes('(Beliefs)'))).toBe(true);
    expect(args[3]).toEqual(['claim-one', 'claim-two']);
    expect(args[4]).toBe(focus);
    expect(vi.mocked(debateGenerateText)).toHaveBeenCalledWith('mid-debate gap analysis', 'mock-gap-prompt', 'gap-model');
  });

  it('no argument network: the prompt gets an empty text list', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([]) as never);
    const s = setup();
    (s.debate as { argument_network?: unknown }).argument_network = undefined;
    await executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    expect(vi.mocked(midDebateGapPrompt).mock.calls[0][3]).toEqual([]);
  });

  it('a generation failure propagates (the caller records and warns)', async () => {
    vi.mocked(debateGenerateText).mockRejectedValue(new Error('boom'));
    const s = setup();
    await expect(executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate)).rejects.toThrow('boom');
    expect(s.addEntry).not.toHaveBeenCalled();
    expect(_gapInjectionCount).toBe(0);
  });

  it('the recorder debate_id comes from the passed activeDebate, not the fresh state', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([gapArg(1)]) as never);
    const s = setup();
    const other = makeSession({ id: 'other-id' } as never);
    await executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, other);
    expect(mockRecords[0].debate_id).toBe('other-id');
  });

  it('the transcript window is the last 20 entries and the summary list is capped at 80 lines', async () => {
    vi.mocked(debateGenerateText).mockResolvedValue(reply([]) as never);
    nodesPerPov = 40;
    const s = setup();
    await executeGapInjection(s.debate, 'scheduled', undefined, 2, s.get, s.set as never, s.addEntry as never, s.debate);
    expect(vi.mocked(formatRecentTranscript).mock.calls[0][1]).toBe(20);
    expect((vi.mocked(midDebateGapPrompt).mock.calls[0][2] as string).split(String.fromCharCode(10))).toHaveLength(80);
  });
});
