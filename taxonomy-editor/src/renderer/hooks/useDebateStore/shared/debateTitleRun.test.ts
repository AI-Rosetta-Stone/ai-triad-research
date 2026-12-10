// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const generate = vi.fn();
vi.mock('./rateLimitRetry', () => ({ debateGenerateText: (...a: unknown[]) => generate(...a) }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { runInteractiveTitleDraft } from './debateTitleRun';

const GOOD = JSON.stringify({ title: 'AI Safety Cannot Wait', description: 'A blog post about AI safety. It argues for outside testing. It lists steps the company supports.' });
const CREATION = 'Discuss: https://blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait';

function store(over: Record<string, unknown> = {}, debateOver: Record<string, unknown> = {}) {
  const state: any = {
    communityReadOnly: false,
    activeDebate: { id: 'd1', title: CREATION, source_type: 'url', source_ref: 'https://blogs.microsoft.com/x', source_content: '# AI safety can\'t wait\n\nBody.', topic: { original: CREATION, refined: null, final: CREATION }, ...debateOver },
    saveDebate: vi.fn(async () => undefined),
    ...over,
  };
  const get = () => state;
  const set = (p: any) => Object.assign(state, p);
  return { state, get, set };
}

beforeEach(() => { generate.mockReset(); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runInteractiveTitleDraft', () => {
  it('stores the drafted title, description, provenance and model, sets session.title, and saves once', async () => {
    generate.mockResolvedValue({ text: GOOD, servedModel: 'served-1' });
    const s = store();
    await runInteractiveTitleDraft(s.get, s.set, 'm-debate', CREATION);
    expect(s.state.activeDebate.topic).toMatchObject({ title: 'AI Safety Cannot Wait', title_provenance: 'ai-drafted', title_model: 'served-1', final: CREATION });
    expect(s.state.activeDebate.topic.description).toContain('outside testing');
    expect(s.state.activeDebate.title).toBe('AI Safety Cannot Wait');
    expect(s.state.saveDebate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('sets session.title ONLY while it is still the creation default: a title the user typed meanwhile is kept', async () => {
    generate.mockResolvedValue({ text: GOOD });
    const s = store({}, { title: 'My own name for this' });
    await runInteractiveTitleDraft(s.get, s.set, 'm', CREATION);
    expect(s.state.activeDebate.title).toBe('My own name for this');
    expect(s.state.activeDebate.topic.title).toBe('AI Safety Cannot Wait');
  });

  it('a refused call (the hosted anonymous limit, a missing key) falls back to the source title, with no description and no throw', async () => {
    generate.mockRejectedValue(new Error('429 anonymous daily limit reached'));
    const s = store();
    await expect(runInteractiveTitleDraft(s.get, s.set, 'm', CREATION)).resolves.toBeUndefined();
    expect(s.state.activeDebate.topic).toMatchObject({ title: "AI safety can't wait", title_provenance: 'fallback' });
    expect(s.state.activeDebate.topic.description).toBeUndefined();
    expect(s.state.activeDebate.title).toBe("AI safety can't wait");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('makes no call for a topic debate, a debate that already has a title, or a read-only community copy', async () => {
    const t = store({}, { source_type: 'topic' });
    await runInteractiveTitleDraft(t.get, t.set, 'm', CREATION);
    const h = store({}, { topic: { original: 'x', refined: null, final: 'x', title: 'Edited', title_provenance: 'human-edited' } });
    await runInteractiveTitleDraft(h.get, h.set, 'm', CREATION);
    const c = store({ communityReadOnly: true });
    await runInteractiveTitleDraft(c.get, c.set, 'm', CREATION);
    expect(generate).not.toHaveBeenCalled();
    expect(h.state.activeDebate.topic.title).toBe('Edited');
  });

  it('writes nothing when another debate became active while the call was out', async () => {
    generate.mockImplementation(async () => { s.state.activeDebate = { ...s.state.activeDebate, id: 'd2' }; return { text: GOOD }; });
    const s = store();
    await runInteractiveTitleDraft(s.get, s.set, 'm', CREATION);
    expect(s.state.activeDebate.id).toBe('d2');
    expect(s.state.activeDebate.topic.title).toBeUndefined();
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });

  it('a title that arrived while the call was out (the user edited it) is never overwritten', async () => {
    generate.mockImplementation(async () => { s.state.activeDebate = { ...s.state.activeDebate, topic: { ...s.state.activeDebate.topic, title: 'Edited meanwhile', title_provenance: 'human-edited' } }; return { text: GOOD }; });
    const s = store();
    await runInteractiveTitleDraft(s.get, s.set, 'm', CREATION);
    expect(s.state.activeDebate.topic.title).toBe('Edited meanwhile');
    expect(s.state.activeDebate.topic.title_provenance).toBe('human-edited');
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });

  it('calls the bridge once with the label, the debate model, the 60 s timeout, temperature 0.2 and a 1,024-token cap', async () => {
    generate.mockResolvedValue({ text: GOOD });
    const s = store();
    await runInteractiveTitleDraft(s.get, s.set, 'm-chosen', CREATION);
    expect(generate).toHaveBeenCalledTimes(1);
    const [label, prompt, model, timeout, temperature, opts] = generate.mock.calls[0];
    expect(label).toBe('debate title');
    expect(String(prompt)).toContain('"title"');
    expect(model).toBe('m-chosen');
    expect(timeout).toBe(60_000);
    expect(temperature).toBe(0.2);
    expect(opts).toEqual({ maxTokens: 1024 });
  });

  it('a failing save does not throw', async () => {
    generate.mockResolvedValue({ text: GOOD });
    const s = store({ saveDebate: vi.fn(async () => { throw new Error('disk'); }) });
    await expect(runInteractiveTitleDraft(s.get, s.set, 'm', CREATION)).resolves.toBeUndefined();
  });
});
