// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1637 (t/1524): an interactive synthesis runs the glossary pass and stores session.glossary; a failure keeps the synthesis and
// logs a WARN; a published community copy is skipped; the admin glossary file is never read or written.

import { describe, it, expect, vi } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

const recorderMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: recorderMock.record }) };
});

const SYNTH = JSON.stringify({ areas_of_agreement: [], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] });
const GLOSSARY = JSON.stringify({
  terms: [{ term: 'the merged design', aliases: [], definition: 'A shared plan with an outside review board.', source_turns: [0] }],
});

function setup(over: Record<string, unknown> = {}) {
  const session = makeSession({
    phase: 'debate',
    transcript: [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'The merged design keeps speed and adds accountability.', taxonomy_refs: [] }],
    ...over,
  });
  useDebateStore.setState({ activeDebate: session as never, debateModel: 'gemini-2.0-flash', communityReadOnly: false });
}

/** The glossary prompt numbers the transcript as [turn N]; the synthesis prompts do not. */
function route(glossaryAnswer: () => Promise<{ text: string; servedModel?: string }>) {
  mockApi.generateText.mockImplementation((prompt: string) => (prompt.includes('[turn 0]') ? glossaryAnswer() : Promise.resolve({ text: SYNTH })));
}

describe('requestSynthesis runs the glossary pass (t/1637)', () => {
  it('stores the generated glossary on the session, naming the model that served the call, and leaves the synthesis in place', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    setup();
    route(async () => ({ text: GLOSSARY, servedModel: 'served-model-x' }));
    await useDebateStore.getState().requestSynthesis();
    const d = useDebateStore.getState().activeDebate!;
    expect(d.transcript.some(e => e.type === 'concluding')).toBe(true);
    expect(d.glossary?.debate_id).toBe(d.id);
    expect(d.glossary?.entries.map(e => e.term)).toEqual(['the merged design']);
    expect(d.glossary?.entries[0].origin).toBe('ai');
    expect(JSON.stringify(d.glossary?.entries[0])).toContain('served-model-x');
    expect(d.phase).toBe('closed');
    expect(info).toHaveBeenCalledWith('[Glossary] glossary pass: 1 proposed, 1 kept'); // t/1720
    info.mockRestore();
    // the renderer has no usage routing: the fallback is named in a WARN
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('instead of the synthesis.glossary usage') }));
  });

  it('a failing model call keeps the synthesis, leaves no glossary, logs a WARN, and is not a debate error', async () => {
    setup();
    route(async () => { throw new Error('model down'); });
    await useDebateStore.getState().requestSynthesis();
    const d = useDebateStore.getState().activeDebate!;
    expect(d.transcript.some(e => e.type === 'concluding')).toBe(true);
    expect(d.glossary).toBeUndefined();
    expect(d.phase).toBe('closed');
    expect(useDebateStore.getState().debateError).toBeNull();
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('Non-critical') }));
  });

  it('a pass that finds no term leaves session.glossary absent (no empty glossary)', async () => {
    setup();
    route(async () => ({ text: JSON.stringify({ terms: [] }) }));
    await useDebateStore.getState().requestSynthesis();
    expect(useDebateStore.getState().activeDebate!.glossary).toBeUndefined();
    // t/1664: a pass that ran and found nothing says so (told apart from one that never ran)
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'info', message: 'glossary pass: 0 proposed, 0 kept' }));
  });

  it('a published community copy is skipped: no glossary call is made', async () => {
    setup();
    useDebateStore.setState({ communityReadOnly: true });
    route(async () => ({ text: GLOSSARY }));
    await useDebateStore.getState().requestSynthesis();
    expect(mockApi.generateText.mock.calls.some(c => String(c[0]).includes('[turn 0]'))).toBe(false);
    expect(useDebateStore.getState().activeDebate!.glossary).toBeUndefined();
    useDebateStore.setState({ communityReadOnly: false });
  });

  it('never writes the admin glossary file', async () => {
    setup();
    const saveAdmin = vi.fn();
    const loadAdmin = vi.fn();
    Object.assign(mockApi, { saveDebateGlossary: saveAdmin, loadDebateGlossary: loadAdmin });
    route(async () => ({ text: GLOSSARY }));
    await useDebateStore.getState().requestSynthesis();
    expect(saveAdmin).not.toHaveBeenCalled();
    expect(loadAdmin).not.toHaveBeenCalled();
  });

  it('a debate with an empty transcript gets no glossary call (the pass is skipped, not run on nothing)', async () => {
    const { runInteractiveGlossaryPass } = await import('../shared/glossaryRun');
    setup({ transcript: [] });
    route(async () => ({ text: GLOSSARY }));
    await runInteractiveGlossaryPass(() => useDebateStore.getState(), (p: unknown) => useDebateStore.setState(p as never), 'm');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(useDebateStore.getState().activeDebate!.glossary).toBeUndefined();
    // t/1664: skipped on an empty transcript is a WARN, not silence
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('The pass was skipped') }));
  });

  it('the glossary call carries the 180 s timeout, the debate model and the topic', async () => {
    setup({ topic: { original: 'o', refined: null, final: 'Should labs self-regulate?' } });
    route(async () => ({ text: GLOSSARY }));
    await useDebateStore.getState().requestSynthesis();
    const call = mockApi.generateText.mock.calls.find(c => String(c[0]).includes('[turn 0]'))!;
    expect(call[1]).toBe('gemini-2.0-flash');
    expect(call[2]).toBe(180_000);
    expect(String(call[0])).toContain('Should labs self-regulate?');
  });

  it('is awaited before the closed transition: the glossary is already stored when the phase becomes closed', async () => {
    setup();
    route(async () => ({ text: GLOSSARY }));
    const seen: boolean[] = [];
    const unsub = useDebateStore.subscribe((st) => { if (st.activeDebate?.phase === 'closed') seen.push(!!st.activeDebate.glossary); });
    await useDebateStore.getState().requestSynthesis();
    unsub();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
  });

  it('a result for a debate that was replaced while the pass ran is dropped (the id guard)', async () => {
    setup();
    route(async () => {
      useDebateStore.setState({ activeDebate: makeSession({ id: 'other-debate', phase: 'closed', transcript: [] }) as never });
      return { text: GLOSSARY };
    });
    const { runInteractiveGlossaryPass } = await import('../shared/glossaryRun');
    await runInteractiveGlossaryPass(() => useDebateStore.getState(), (p: unknown) => useDebateStore.setState(p as never), 'm');
    expect(useDebateStore.getState().activeDebate!.id).toBe('other-debate');
    expect(useDebateStore.getState().activeDebate!.glossary).toBeUndefined();
  });

  it('a throw inside the pass never fails the synthesis: no debateError, and the transcript keeps the synthesis entry', async () => {
    setup();
    mockApi.generateText.mockImplementation((prompt: string) => (prompt.includes('[turn 0]') ? Promise.reject(new Error('boom')) : Promise.resolve({ text: SYNTH })));
    await useDebateStore.getState().requestSynthesis();
    expect(useDebateStore.getState().debateError).toBeNull();
    expect(useDebateStore.getState().activeDebate!.transcript.some(e => e.type === 'concluding')).toBe(true);
  });

  it('the community skip is decided in the pass itself: with communityReadOnly set it makes no call and stores nothing', async () => {
    const { runInteractiveGlossaryPass } = await import('../shared/glossaryRun');
    setup();
    useDebateStore.setState({ communityReadOnly: true });
    route(async () => ({ text: GLOSSARY }));
    await runInteractiveGlossaryPass(() => useDebateStore.getState(), (p: unknown) => useDebateStore.setState(p as never), 'm');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(useDebateStore.getState().activeDebate!.glossary).toBeUndefined();
    useDebateStore.setState({ communityReadOnly: false });
    // and the same call on a personal debate does run (so the skip above is the community check, not an empty setup)
    await runInteractiveGlossaryPass(() => useDebateStore.getState(), (p: unknown) => useDebateStore.setState(p as never), 'm');
    expect(useDebateStore.getState().activeDebate!.glossary?.entries).toHaveLength(1);
  });

  it('a throw out of runGlossaryPass itself is caught in the wiring: a WARN, no glossary, no rejection', async () => {
    vi.resetModules();
    vi.doMock('@lib/debate/glossaryPass', () => ({ runGlossaryPass: vi.fn().mockRejectedValue(new Error('pass blew up')) }));
    try {
      // the reset modules have an unbound topic: bind it, or the pass stops at storeTopic() and never reaches the throw below
      const { bindDocumentTopic } = await import('../../../topic/documentTopic');
      const { BUILTIN_AI_CONTEXT } = await import('@lib/topic/browser');
      bindDocumentTopic(BUILTIN_AI_CONTEXT);
      const { runInteractiveGlossaryPass } = await import('../shared/glossaryRun');
      const state = { communityReadOnly: false, activeDebate: { id: 'd1', topic: { final: 't' }, transcript: [{ id: 'e1' }] } as Record<string, unknown> };
      const set = vi.fn();
      await expect(runInteractiveGlossaryPass(() => state, set, 'm')).resolves.toBeUndefined();
      expect(set).not.toHaveBeenCalled();
      expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('Non-critical'), error: expect.objectContaining({ message: expect.stringContaining('pass blew up') }) }));
    } finally {
      vi.doUnmock('@lib/debate/glossaryPass');
      vi.resetModules();
    }
  });
});
