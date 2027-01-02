// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3818: run, stop and continue a part's debate from the store.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { draftWording } from '@lib/debate/draftTest/callCount';
import { __resetRunLeasesForTests } from '../shared/debateRunLease';
import type { DebateSession } from '@lib/debate/types';

// The run itself, with made-up model names; which models may run a draft is draftModelGuard's test (t/3868).
vi.mock('../../../components/debate/draftParts.flag', () => ({ DRAFT_PARTS_ENABLED: false }));
const { record, ground, summarizePart, checkPart, wordPart } = vi.hoisted(() => ({ record: vi.fn(), ground: vi.fn(), summarizePart: vi.fn(), checkPart: vi.fn(), wordPart: vi.fn() }));
vi.mock('@lib/debate/draftTest/wording', () => ({ wordPart }));
// The real module apart from the summary itself: the second reading (t/3974) reads the turns through it.
vi.mock('@lib/debate/draftTest/summary', async importOriginal => ({ ...await importOriginal<object>(), summarizePart }));
vi.mock('@lib/debate/draftTest/check', () => ({ checkPart }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, setEventContext: vi.fn() }) }));
vi.mock('../shared/taxonomyContext', async orig => ({ ...await orig<object>(), getRelevantTaxonomyContext: ground, getAllKnownNodeIds: () => new Set<string>() }));

// Read as a turn that raises nothing, as a reasons reply that holds no listed problem, and as no two problems the same.
const NONE = '{"position":"none","problems":[],"taxonomy_ids":[],"same":[],"why":[{"problem":"L1","stand":"none"}]}';
const session = (extra: Record<string, unknown> = {}) => ({
  id: 'd1', title: 'T', use: 'test_draft', phase: 'clarification', transcript: [], updated_at: 'x',
  active_povers: ['accelerationist', 'safetyist'], topic: { original: 'q', refined: null, final: 'q' },
  draft_test: {
    agenda: ['P1', 'P2'],
    parts: [
      { id: 'P1', title: 'One', text: 'First part.', after: '\n\n', state: 'not_started', entry_ids: [] },
      { id: 'P2', title: 'Two', text: 'Second part.', after: '', state: 'not_started', entry_ids: [] },
    ],
  },
  ...extra,
}) as unknown as DebateSession;

const store = () => useDebateStore.getState();
const parts = () => store().activeDebate!.draft_test!.parts;
const open = (extra?: Record<string, unknown>) => useDebateStore.setState({ activeDebateId: 'd1', activeDebate: session(extra), communityReadOnly: false, _saveInFlight: false, debateModel: 'gemini-test', debateError: null });

beforeEach(() => {
  __resetRunLeasesForTests();
  record.mockClear();
  ground.mockReset().mockResolvedValue({ povNodes: [], situationNodes: [], policyRegistry: [], nodeScores: new Map() });
  mockApi.generateText.mockReset().mockResolvedValue({ text: NONE });
  // The summary lists one problem; the second reading keeps it and says who read it.
  summarizePart.mockReset().mockImplementation(async (test, partId, _transcript, deps) => {
    await deps.ask('summary prompt');
    const next = { ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, checked_by: undefined, list_stale: undefined, problems: [{ id: `${partId}-1`, title: 'x', what: 'x', quote: 'x', raised_by: [], entry_ids: [], fixes: [] }] } : p)) };
    await deps.save(next);
    return next;
  });
  checkPart.mockReset().mockImplementation(async (test, partId, _transcript, deps) => {
    await deps.ask('check prompt');
    await deps.save({ ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, checked_by: { model: deps.model, same_family: deps.sameFamily } } : p)) });
  });
  wordPart.mockReset().mockImplementation(async (test, partId, _transcript, deps) => {
    await deps.ask('wording prompt');
    await deps.save({ ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, worded_by: deps.model } : p)) });
  });
  draftWording.inApp = false;
  open();
});

describe('debateDraftPart and debateDraftAgenda', () => {
  it('says where the whole draft ends in every prompt that holds it, so Claude can store it (t/4017)', async () => {
    await store().debateDraftAgenda();
    const end = '=== END THE WHOLE DRAFT (background) ===';
    const calls = mockApi.generateText.mock.calls;
    const holding = calls.filter(c => (c[0] as string).includes(end));
    expect(holding.length).toBeGreaterThan(0);
    for (const [prompt, , , , opts] of holding) expect(opts.cachePrefixEnds[0]).toBe((prompt as string).indexOf(end) + end.length);
    expect(calls.filter(c => !(c[0] as string).includes(end)).every(c => c[4].cachePrefixEnds.length === 0)).toBe(true);
  });

  it('keeps each try with the debate\u2019s diagnostics and in no log (t/3990)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockApi.generateText.mockReset().mockRejectedValue(new Error('down'));
    await store().debateDraftPart('P1');
    const { draft_calls: calls, draft_prompt_blocks: blocks } = store().activeDebate!.diagnostics!;
    expect(calls!.length).toBeGreaterThanOrEqual(4);
    expect(calls!.every(c => c.step === 'turn' && c.model === 'gemini-test' && c.unused === 'the AI call failed (Error)' && c.answer === undefined)).toBe(true);
    expect(blocks!.join('')).toContain('First part.');
    expect(JSON.stringify([record.mock.calls, warn.mock.calls])).not.toContain('First part.');
    warn.mockRestore();
  });

  it('saves the debate after a cut-off try that nothing else would save (t/3990)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const real = store().saveDebate;
    let saved = 0;
    useDebateStore.setState({ saveDebate: async () => { saved = store().activeDebate!.diagnostics?.draft_calls?.length ?? 0; } });
    // A stopped first look changes nothing, so no save but the one for the calls follows it.
    mockApi.generateText.mockReset().mockImplementation(async () => { store().stopDebateRun(); throw new Error('aborted'); });
    await store().lookAtDraft();
    expect(mockApi.generateText).toHaveBeenCalled();
    expect(saved).toBe(mockApi.generateText.mock.calls.length);
    useDebateStore.setState({ saveDebate: real });
  });

  it('debates the agenda with the debate\u2019s own debaters, matching on this computer only and with no fallback model', async () => {
    await store().debateDraftAgenda();
    expect(parts().map(p => p.state)).toEqual(['done', 'done']);
    // Two parts: two replies, the summary, the second reading, the mark and both readers' reasons each (t/3995,
    // t/4009), and a join once the second part's problem can be compared with the first's.
    expect(mockApi.generateText).toHaveBeenCalledTimes(15);
    expect(mockApi.generateText.mock.calls.every(c => c[4].noFallback === true)).toBe(true);
    expect(ground).toHaveBeenCalledWith('accelerationist', 'First part.', '', undefined, { localOnly: true, draftText: true });
    expect(store().activeDebate!.transcript).toHaveLength(4);
    expect(store().debateGenerating).toBeNull();
  });

  it('Stop keeps what was said, and continuing asks no camp twice', async () => {
    mockApi.generateText.mockImplementationOnce(async () => ({ text: NONE })).mockImplementationOnce(async () => { store().stopDebateRun(); throw new Error('aborted'); });
    await store().debateDraftPart('P1');
    expect(parts()[0].state).toBe('stopped');
    expect(parts()[0].entry_ids).toHaveLength(1);
    mockApi.generateText.mockReset().mockResolvedValue({ text: NONE });
    await store().debateDraftPart('P1');
    expect(parts()[0].state).toBe('done');
    // The one reply that was missing, then the summary, the second reading, the mark and both readers' reasons.
    expect(mockApi.generateText).toHaveBeenCalledTimes(6);
  });

  it('sends nothing to a company the author did not keep, and says why', async () => {
    open({ draft_test: { ...session().draft_test, ai_companies: { run: 'claude' } } });
    await store().debateDraftPart('P1');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(ground).not.toHaveBeenCalled();
    expect(store().debateError).toContain('claude');
  });

  it('sends nothing when the matching on this computer fails, and says why', async () => {
    ground.mockRejectedValue(new Error('The draft was not sent anywhere.'));
    await store().debateDraftPart('P1');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(store().debateError).toBe('The draft was not sent anywhere.');
  });

  it('keeps an edit the author made to another part while this one ran', async () => {
    mockApi.generateText.mockImplementationOnce(async () => { store().setDraftPartFixed('P2', true); return { text: NONE }; });
    await store().debateDraftPart('P1');
    expect(parts()[1].fixed).toBe(true);
    expect(parts()[0].state).toBe('done');
  });

  it('the first look saves each debater\u2019s answer and orders the agenda', async () => {
    mockApi.generateText.mockResolvedValue({ text: '{"parts":[{"part":1,"answer":"none"},{"part":2,"answer":"objection","need":"a source"}]}' });
    await expect(store().lookAtDraft()).resolves.toEqual([]);
    expect(parts()[1].sort).toEqual({ accelerationist: 'objection', safetyist: 'objection' });
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P2', 'P1']);
    expect(mockApi.generateText.mock.calls[0][4]).toMatchObject({ noFallback: true });
    // The first look's reply grows with the draft, so it states a limit.
    expect(mockApi.generateText.mock.calls[0][4].maxTokens).toBeGreaterThan(0);
  });

  it('a first look that was stopped changes nothing', async () => {
    mockApi.generateText.mockImplementation(async () => { store().stopDebateRun(); throw new Error('aborted'); });
    await store().lookAtDraft();
    expect(parts()[0].sort).toBeUndefined();
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P1', 'P2']);
  });

  it('the second reader is the company the author kept, and an answer given while it reads is not lost', async () => {
    open({ draft_test: { ...session().draft_test, ai_companies: { run: 'gemini', check: 'claude' } } });
    mockApi.generateText.mockImplementation(async (prompt: string) => {
      if (prompt === 'check prompt') store().setDraftProblemFields('P1', 'P1-1', { priority: 'high' as never });
      return { text: NONE };
    });
    await store().debateDraftPart('P1');
    const checkCall = mockApi.generateText.mock.calls.find(c => c[0] === 'check prompt')!;
    expect(checkCall[1]).toContain('claude');
    expect(parts()[0].checked_by).toMatchObject({ same_family: false });
    expect(parts()[0].problems![0]).toMatchObject({ id: 'P1-1', priority: 'high' });
  });

  it('a Claude debate with Google kept is checked by the measured Google model, not the basic tier (t/3971)', async () => {
    open({ draft_test: { ...session().draft_test, ai_companies: { run: 'claude', check: 'gemini' } } });
    useDebateStore.setState({ debateModel: 'claude-sonnet-5-6' });
    mockApi.generateText.mockResolvedValue({ text: NONE });
    await store().debateDraftPart('P1');
    expect(mockApi.generateText.mock.calls.find(c => c[0] === 'check prompt')![1]).toBe('gemini-3.8-flash');
    expect(parts()[0].checked_by).toEqual({ model: 'gemini-3.8-flash', same_family: false });
  });

  it('the second reading is sent with its own time limit, twice at most, and a part that times out stays unchecked (t/3974)', async () => {
    const actual = await vi.importActual<typeof import('@lib/debate/draftTest/check')>('@lib/debate/draftTest/check');
    checkPart.mockImplementation(actual.checkPart);
    mockApi.generateText.mockImplementation(async (_prompt: string, _model: string, _timeout: unknown, _temperature: unknown, o: { purpose: string }) => {
      if (o.purpose === 'draft-check') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      return { text: NONE };
    });
    await store().debateDraftPart('P1');
    const checks = mockApi.generateText.mock.calls.filter(c => c[4].purpose === 'draft-check');
    expect(checks.map(c => c[2])).toEqual([300_000, 300_000]);
    // Every other call keeps the model's own limit.
    expect(mockApi.generateText.mock.calls.filter(c => c[4].purpose !== 'draft-check').every(c => c[2] === undefined)).toBe(true);
    expect(parts()[0].problems).toHaveLength(1);
    expect(parts()[0].checked_by).toBeUndefined();
  });

  it('marks where a part cannot work only once the list has had its second reading (t/4009)', async () => {
    mockApi.generateText.mockImplementation(async (_prompt: string, _model: string, _timeout: unknown, _temperature: unknown, o: { purpose: string }) =>
      ({ text: o.purpose === 'draft-mark' ? '{"problems":[{"n":1,"effect":"cannot work"}]}' : NONE }));
    checkPart.mockImplementationOnce(async () => undefined);
    await store().debateDraftPart('P1');
    const marks = () => mockApi.generateText.mock.calls.filter(c => c[4].purpose === 'draft-mark').length;
    expect(marks()).toBe(0);
    await store().debateDraftPart('P1');
    expect(marks()).toBe(1);
    expect(parts()[0].problems![0].cannot_work).toBe(true);
    expect(parts()[0].marked_by).toBe('gemini-test');
    expect(store().activeDebate!.diagnostics!.draft_calls!.filter(c => c.step === 'mark')).toHaveLength(1);
  });

  const wordingAsked = () => mockApi.generateText.mock.calls.filter(c => c[4].purpose === 'draft-wording').length;

  it('asks for no wording while the switch is off (t/4030)', async () => {
    await store().debateDraftPart('P1');
    expect(wordPart).not.toHaveBeenCalled();
    expect(wordingAsked()).toBe(0);
  });

  it('with the switch on, asks once for the wording and keeps it (t/4030)', async () => {
    draftWording.inApp = true;
    await store().debateDraftPart('P1');
    expect(wordingAsked()).toBe(1);
    expect(parts()[0].worded_by).toBe('gemini-test');
  });

  it('keeps the list unjoined when the author answers a problem while it is being joined (t/4009)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const problem = (id: string) => ({ id, title: 'x', what: 'x', quote: 'x', raised_by: [], entry_ids: [], fixes: [] });
    summarizePart.mockImplementationOnce(async (test, partId, _transcript, deps) => {
      const next = { ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, problems: [problem('P1-1'), problem('P1-2')] } : p)) };
      await deps.save(next);
      return next;
    });
    mockApi.generateText.mockImplementation(async (_prompt: string, _model: string, _timeout: unknown, _temperature: unknown, o: { purpose: string }) => {
      if (o.purpose === 'draft-join') store().setDraftProblemFields('P1', 'P1-2', { priority: 'high' as never });
      return { text: o.purpose === 'draft-join' ? '{"same":[[1,2]]}' : NONE };
    });
    await store().debateDraftPart('P1');
    expect(parts()[0].problems!.map(p => p.id)).toEqual(['P1-1', 'P1-2']);
    expect(parts()[0].problems![1].priority).toBe('high');
    expect(parts()[0].joined_by).toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toContain('left as it was');
    warn.mockRestore();
  });

  it('a second reading that never works leaves the list unjoined with a warning, and nothing waiting (t/4009)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    checkPart.mockImplementation(async () => undefined);
    await store().debateDraftPart('P1');
    await store().debateDraftPart('P1');
    expect(mockApi.generateText.mock.calls.filter(c => c[4].purpose === 'draft-join' || c[4].purpose === 'draft-mark')).toEqual([]);
    expect(parts()[0]).toMatchObject({ state: 'done' });
    expect(parts()[0].problems).toHaveLength(1);
    expect(parts()[0].marked_by).toBeUndefined();
    expect(warn.mock.calls.flat().join(' ')).toContain('not joined or marked');
    expect(store().debateGenerating).toBeNull();
    expect(store().debateError).toBeNull();
    warn.mockRestore();
  });

  it('a part that is done but has no list yet gets one, without being debated again', async () => {
    summarizePart.mockImplementationOnce(async test => test);
    await store().debateDraftPart('P1');
    expect(parts()[0].problems).toBeUndefined();
    const said = parts()[0].entry_ids;
    mockApi.generateText.mockClear();
    await store().debateDraftPart('P1');
    expect(parts()[0].problems).toHaveLength(1);
    expect(parts()[0].entry_ids).toEqual(said);
    const sent = mockApi.generateText.mock.calls.map(c => c[0]);
    expect(sent.slice(0, 2)).toEqual(['summary prompt', 'check prompt']);
    // Then the mark, and every reader is asked about the listed problem, whoever raised it.
    expect(sent[2]).toContain('WHAT EACH PROBLEM DOES TO ITS PART');
    expect(sent.slice(3)).toHaveLength(2);
  });

  it('a list whose second reading did not finish is checked by "debate all", without a new debate', async () => {
    checkPart.mockImplementationOnce(async () => undefined);
    await store().debateDraftPart('P1');
    expect(parts()[0].checked_by).toBeUndefined();
    const said = parts()[0].entry_ids;
    mockApi.generateText.mockClear();
    await store().debateDraftAgenda();
    expect(parts()[0].checked_by).toBeDefined();
    expect(parts()[0].entry_ids).toEqual(said);
    // P1 needs its second reading and then the mark (its reasons were asked); P2 is debated, listed, read, joined,
    // marked and asked about.
    expect(mockApi.generateText).toHaveBeenCalledTimes(10);
  });

  it('a list with nothing to check is not taken for unfinished work', async () => {
    summarizePart.mockImplementation(async (test, partId, _transcript, deps) => {
      const next = { ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, problems: [] } : p)) };
      await deps.save(next);
      return next;
    });
    checkPart.mockImplementation(async () => undefined);
    await store().debateDraftAgenda();
    mockApi.generateText.mockClear();
    await store().debateDraftAgenda();
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('running a finished, checked part by hand debates it again', async () => {
    await store().debateDraftPart('P1');
    const said = parts()[0].entry_ids;
    await store().debateDraftPart('P1');
    expect(parts()[0].entry_ids).not.toEqual(said);
  });

  it('what the author does on a finished part while another runs is kept', async () => {
    await store().debateDraftPart('P1');
    mockApi.generateText.mockImplementationOnce(async () => { store().setDraftProblemFields('P1', 'P1-1', { priority: 'high' as never }); return { text: NONE }; });
    await store().debateDraftPart('P2');
    expect(parts()[1].state).toBe('done');
    expect(parts()[0].problems![0]).toMatchObject({ priority: 'high' });
  });

  it('a model switched during a run changes nothing until the next run', async () => {
    mockApi.generateText.mockImplementationOnce(async () => { useDebateStore.setState({ debateModel: 'gemini-3.1-flash-lite' }); return { text: NONE }; });
    await store().debateDraftAgenda();
    expect(new Set(mockApi.generateText.mock.calls.map(c => c[1]))).toEqual(new Set(['gemini-test']));
  });

  it('gives a Flash-Lite debater no taxonomy ideas', async () => {
    useDebateStore.setState({ debateModel: 'gemini-3.1-flash-lite' });
    await store().debateDraftPart('P1');
    expect(parts()[0].state).toBe('done');
    expect(ground).not.toHaveBeenCalled();
  });

  it('ends the run once the author opens another draft debate: nothing more is sent or written', async () => {
    const other = session({ id: 'd2' });
    mockApi.generateText.mockImplementationOnce(async () => { useDebateStore.setState({ activeDebateId: 'd2', activeDebate: other, debateModel: 'claude-test' }); return { text: NONE }; });
    await store().debateDraftAgenda();
    expect(mockApi.generateText).toHaveBeenCalledTimes(1);
    expect(summarizePart).not.toHaveBeenCalled();
    expect(store().activeDebate).toBe(other);
  });

  it('keeps a mark the author set on the part that is running', async () => {
    mockApi.generateText.mockImplementationOnce(async () => { store().setDraftPartFixed('P1', true); return { text: NONE }; });
    await store().debateDraftPart('P1');
    expect(parts()[0].fixed).toBe(true);
  });

  it('a first look keeps nothing for a part whose words changed while it ran', async () => {
    mockApi.generateText.mockImplementation(async () => {
      const debate = store().activeDebate!;
      useDebateStore.setState({ activeDebate: { ...debate, draft_test: { ...debate.draft_test!, parts: parts().map(p => (p.id === 'P1' ? { ...p, text: 'New words.' } : p)) } } });
      return { text: '{"parts":[{"part":1,"answer":"objection","need":"a source"},{"part":2,"answer":"none"}]}' };
    });
    await store().lookAtDraft();
    expect(parts()[0].sort).toBeUndefined();
    expect(parts()[1].sort).toBeDefined();
  });

  it('a first look stopped as its last answer arrives changes nothing', async () => {
    let calls = 0;
    mockApi.generateText.mockImplementation(async () => {
      if (++calls === 2) store().stopDebateRun();
      return { text: '{"parts":[{"part":1,"answer":"none"},{"part":2,"answer":"objection","need":"a source"}]}' };
    });
    mockApi.saveDebateSession.mockClear();
    await store().lookAtDraft();
    // The one save is for the calls that were made (t/3990).
    expect(mockApi.saveDebateSession).toHaveBeenCalledTimes(1);
    expect(store().activeDebate!.diagnostics!.draft_calls).toHaveLength(2);
    expect(parts()[0].sort).toBeUndefined();
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P1', 'P2']);
  });

  it('never compresses a debate on the author\u2019s own draft', async () => {
    open({ transcript: Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, speaker: 'user', type: 'statement', content: 'x', taxonomy_refs: [] })) });
    await store().compressOldTranscript();
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('saves the parts given at creation, and sends nothing (t/3839)', async () => {
    const draftTest = session().draft_test;
    mockApi.generateText.mockClear();
    await store().createDebate('Discuss: x', ['accelerationist', 'safetyist'], false, 'document', '', 'The draft.', undefined, undefined, undefined, undefined, { use: 'test_draft', draftTest });
    expect((mockApi.saveDebateSession.mock.calls.at(-1)![0] as DebateSession).draft_test).toEqual(draftTest);
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('is not reachable yet: creating a Test my draft debate makes no draft_test (t/3810)', async () => {
    await store().createDebate('Discuss: x', ['accelerationist', 'safetyist'], false, 'document', '', 'The draft.', undefined, undefined, undefined, undefined, { use: 'test_draft' });
    expect((mockApi.saveDebateSession.mock.calls.at(-1)![0] as DebateSession).draft_test).toBeUndefined();
  });
});

describe('debateDraftFurther and a list older than its debate (t/3808)', () => {
  const debated = async () => {
    // Every reply is 'no objection', so nothing is left open.
    await store().debateDraftPart('P1');
    mockApi.generateText.mockClear();
  };
  const stale = () => useDebateStore.setState({ activeDebate: { ...store().activeDebate!, draft_test: { ...store().activeDebate!.draft_test!, parts: parts().map(p => (p.id === 'P1' ? { ...p, list_stale: true as const } : p)) } } });
  const asked = () => mockApi.generateText.mock.calls.map(c => c[0]).filter(c => c.endsWith(' prompt'));

  it.each([['the run of the part', () => store().debateDraftPart('P1')], ['Debate all', () => store().debateDraftAgenda()]])(
    '%s rebuilds a stale list and checks it again, without debating the part again', async (_how, run) => {
      await debated();
      stale();
      const said = [...parts()[0].entry_ids];
      summarizePart.mockClear();
      checkPart.mockClear();
      await run();
      expect(summarizePart.mock.calls.filter(c => c[1] === 'P1')).toHaveLength(1);
      expect(parts()[0].entry_ids).toEqual(said);
    });

  it('keeps what the author put on a problem while the list was being rebuilt', async () => {
    await debated();
    stale();
    summarizePart.mockImplementationOnce(async (test, _partId, _transcript, deps) => {
      store().setDraftProblemFields('P1', 'P1-1', { priority: 'high' as never });
      await deps.save(test);
      return test;
    });
    await store().debateDraftPart('P1');
    expect(parts()[0].problems![0]).toMatchObject({ priority: 'high' });
  });

  it('runs one more round on an open change, then rebuilds the list and checks it', async () => {
    const OPPOSED = '{"position":"objection","problems":[{"quote":"First part","what_goes_wrong":"Too much work."}],"fixes":[{"problem":"N1","change":"Log weekly."}],"taxonomy_ids":[]}';
    const OBJECTS = '{"verdicts":[{"fix":"F1","answer":"object","reason":"r"}],"new_problems":[],"new_fixes":[],"own":[],"taxonomy_ids":[]}';
    mockApi.generateText.mockImplementation(async (prompt: string) => ({ text: prompt.includes('LATER ROUND') ? OBJECTS : OPPOSED }));
    await store().debateDraftPart('P1');
    const before = parts()[0].entry_ids.length;
    summarizePart.mockClear();
    checkPart.mockClear();
    await store().debateDraftFurther('P1');
    expect(store().debateError).toBeNull();
    expect(parts()[0]).toMatchObject({ state: 'done' });
    expect(parts()[0].entry_ids.length).toBeGreaterThan(before);
    expect(summarizePart).toHaveBeenCalledTimes(1);
    expect(checkPart).toHaveBeenCalledTimes(1);
  });

  it('makes no AI call on a community debate the viewer cannot edit', async () => {
    await debated();
    // A stale list is work this action would otherwise do, so the guard is what stops it.
    stale();
    summarizePart.mockClear();
    useDebateStore.setState({ communityReadOnly: true });
    await store().debateDraftFurther('P1');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(summarizePart).not.toHaveBeenCalled();
  });

  it('gives the list and its second reading the engine\u2019s room to answer (t/3863)', async () => {
    // A listed model with a large limit: one the registry doesn't know keeps the default.
    useDebateStore.setState({ debateModel: 'claude-sonnet-5-6' });
    await store().debateDraftPart('P1');
    const rooms = Object.fromEntries(mockApi.generateText.mock.calls.map(c => [c[4].purpose, c[4].maxTokens]));
    // The engine's cap, not the provider's default and not the model's 128,000.
    expect(rooms['draft-summary']).toBe(65_536);
    expect(rooms['draft-check']).toBeGreaterThan(8192);
  });

  it('refuses a part with nothing left open, and says why', async () => {
    await store().debateDraftPart('P1');
    mockApi.generateText.mockClear();
    await store().debateDraftFurther('P1');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(store().debateError).toContain('anything left open');
  });
});

describe('each reader\u2019s reasons (t/3962)', () => {
  const WHY = '{"why":[{"problem":"L1","stand":"objection","words_take_for_granted":"x"}]}';
  const isWhy = (prompt: string) => prompt.includes('YOUR REASONS');
  const asked = () => mockApi.generateText.mock.calls.filter(c => isWhy(c[0])).length;
  const problem = () => parts()[0].problems![0];
  const answers = (why: string, during?: () => void) => mockApi.generateText.mockImplementation(async (prompt: string) => {
    if (!isWhy(prompt)) return { text: NONE };
    during?.();
    return { text: why };
  });
  beforeEach(() => {
    summarizePart.mockImplementation(async (test, partId, _transcript, deps) => {
      const next = { ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, list_stale: undefined, problems: [{ id: `${partId}-1`, what: 'x', quote: 'x', raised_by: ['accelerationist', 'safetyist'], entry_ids: [], fixes: [] }] } : p)) };
      await deps.save(next);
      return next;
    });
    answers(WHY);
  });

  it('asks each reader once after the debate, with no fallback model', async () => {
    await store().debateDraftPart('P1');
    expect(asked()).toBe(2);
    expect(mockApi.generateText.mock.calls.filter(c => isWhy(c[0])).every(c => c[4].noFallback === true)).toBe(true);
    expect(problem().why).toEqual({ accelerationist: { takes_for_granted: 'x' }, safetyist: { takes_for_granted: 'x' } });
    expect(problem().why_asked_again).toBeUndefined();
  });

  it('gives the reasons call the same room to answer as the second reading', async () => {
    open({ active_povers: ['accelerationist'] });
    // A model the registry knows, so it has a reply limit to state.
    useDebateStore.setState({ debateModel: 'claude-sonnet-5-6' });
    await store().debateDraftPart('P1');
    const limit = (match: (prompt: string) => boolean) => mockApi.generateText.mock.calls.find(c => match(c[0]))![4].maxTokens;
    expect(limit(isWhy)).toBeGreaterThan(0);
    expect(limit(isWhy)).toBe(limit(p => p === 'check prompt'));
  });

  it('asks them when the second reading did not finish', async () => {
    checkPart.mockImplementation(async () => undefined);
    await store().debateDraftPart('P1');
    expect(asked()).toBe(2);
  });

  it('asks only again where an answer was unreadable, keeping what the author did meanwhile', async () => {
    answers('not an answer');
    await store().debateDraftPart('P1');
    expect(problem().why).toEqual({ accelerationist: 'unread', safetyist: 'unread' });
    const said = parts()[0].entry_ids;
    mockApi.generateText.mockClear();
    answers(WHY, () => store().setDraftProblemFields('P1', 'P1-1', { priority: 'high' as never }));
    await store().askDraftReasons('P1');
    expect(mockApi.generateText).toHaveBeenCalledTimes(2);
    expect(parts()[0].entry_ids).toEqual(said);
    expect(problem()).toMatchObject({ priority: 'high', why_asked_again: ['accelerationist', 'safetyist'] });
    expect(problem().why!.safetyist).toEqual({ takes_for_granted: 'x' });
  });

  it('marks reasons asked when a finished part is picked up later', async () => {
    summarizePart.mockImplementationOnce(async test => test);
    await store().debateDraftPart('P1');
    await store().debateDraftPart('P1');
    expect(problem().why_asked_again).toEqual(['accelerationist', 'safetyist']);
  });

  it('missing reasons alone never run a part', async () => {
    answers('not an answer');
    await store().debateDraftAgenda();
    mockApi.generateText.mockClear();
    await store().debateDraftAgenda();
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });
});
