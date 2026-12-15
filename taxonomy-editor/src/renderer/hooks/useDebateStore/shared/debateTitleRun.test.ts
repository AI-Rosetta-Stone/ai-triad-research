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

  it('makes no call for a short typed topic, a debate that already has a title, or a read-only community copy', async () => {
    const t = store({}, { source_type: 'topic', topic: { original: 'Should AI be paused?', refined: null, final: 'Should AI be paused?' } });
    await runInteractiveTitleDraft(t.get, t.set, 'm', CREATION);
    expect(t.state.activeDebate.topic.title).toBeUndefined();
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

describe('a typed-topic debate (t/2190, PI D-159)', () => {
  const LONG = 'Should frontier AI laboratories be legally required to submit their most capable models to independent third-party testing before release?';
  const topicStore = (final = LONG, over: Record<string, unknown> = {}) => store({}, { source_type: 'topic', source_ref: '', source_content: '', title: final, topic: { original: final, refined: null, final }, ...over });

  it('over 60 characters: drafts from the TOPIC text (not source_content), stores topic.title with no description, sets session.title and saves once', async () => {
    generate.mockResolvedValue({ text: JSON.stringify({ title: 'Mandatory independent testing of frontier models' }), servedModel: 'served-2' });
    const s = topicStore();
    await runInteractiveTitleDraft(s.get, s.set, 'm', LONG);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(String(generate.mock.calls[0][1])).toContain('independent third-party testing');
    expect(s.state.activeDebate.topic).toMatchObject({ title: 'Mandatory independent testing of frontier models', title_provenance: 'ai-drafted', title_model: 'served-2', final: LONG });
    expect(s.state.activeDebate.topic.description).toBeUndefined();
    expect(s.state.activeDebate.title).toBe('Mandatory independent testing of frontier models');
    expect(s.state.saveDebate).toHaveBeenCalledTimes(1);
  });

  it('drafts from the topic as it stands NOW (topic.final), not the original the user first typed (Quality p/57#898)', async () => {
    generate.mockResolvedValue({ text: JSON.stringify({ title: 'A drafted title' }) });
    const ORIGINAL = 'A short original topic';
    const s = topicStore(LONG, { topic: { original: ORIGINAL, refined: null, final: LONG } });
    await runInteractiveTitleDraft(s.get, s.set, 'm', LONG);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(String(generate.mock.calls[0][1])).toContain('independent third-party testing');
    expect(String(generate.mock.calls[0][1])).not.toContain(ORIGINAL);
  });

  it('exactly 60 characters: no call and nothing stored', async () => {
    const sixty = 'x'.repeat(60);
    const s = topicStore(sixty);
    await runInteractiveTitleDraft(s.get, s.set, 'm', sixty);
    expect(generate).not.toHaveBeenCalled();
    expect(s.state.activeDebate.topic.title).toBeUndefined();
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });

  it('61 characters: a call is made', async () => {
    generate.mockResolvedValue({ text: JSON.stringify({ title: 'A drafted title' }) });
    const s = topicStore('y'.repeat(61));
    await runInteractiveTitleDraft(s.get, s.set, 'm', 'y'.repeat(61));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('a refused call falls back to the topic cut at 60 characters, provenance fallback, no throw', async () => {
    generate.mockRejectedValue(new Error('429 anonymous daily limit reached'));
    const s = topicStore();
    await expect(runInteractiveTitleDraft(s.get, s.set, 'm', LONG)).resolves.toBeUndefined();
    const title = s.state.activeDebate.topic.title as string;
    expect(s.state.activeDebate.topic.title_provenance).toBe('fallback');
    expect(title.length).toBeLessThanOrEqual(60);
    expect(LONG.startsWith(title.replace(/…$/, '').trim())).toBe(true);
  });

  it('a topic that already has a title (a reload, a user edit) makes no call', async () => {
    const s = topicStore(LONG, { topic: { original: LONG, refined: null, final: LONG, title: 'Mine', title_provenance: 'human-edited' } });
    await runInteractiveTitleDraft(s.get, s.set, 'm', LONG);
    expect(generate).not.toHaveBeenCalled();
    expect(s.state.activeDebate.topic.title).toBe('Mine');
  });
});
