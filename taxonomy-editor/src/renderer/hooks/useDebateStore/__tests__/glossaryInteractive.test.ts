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
});
