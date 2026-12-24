// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2493 (PI UX t/2492): the shared short-title generator. A debate topic goes through it unchanged; a chat or an op-ed gets its own noun in the prompt and its own cap.
import { describe, it, expect, vi } from 'vitest';
import { draftShortTitle, draftDebateTitle, TITLE_MAX_CHARS, SHORT_TITLE_MIN_CAP, SHORT_TITLE_MAX_CAP } from './debateTitle.js';
import { topicTitlePrompt, titleRewritePrompt } from './prompts/debateTitle.js';

const LONG = 'Should a national regulator require licences for training the largest AI models, and who should hold that power?';
const reply = (title: string) => JSON.stringify({ title });

const run = (over: Partial<Parameters<typeof draftShortTitle>[0]> & { replies?: string[] } = {}) => {
  const replies = [...(over.replies ?? [reply('Licensing the largest AI models')])];
  const prompts: string[] = [];
  const warn = vi.fn();
  const generate = vi.fn(async (p: string) => { prompts.push(p); return replies.shift() ?? reply('Licensing the largest AI models'); });
  const { replies: _r, ...rest } = over;
  return { promise: draftShortTitle({ kind: 'chat', text: LONG, model: 'm', generate, warn, ...rest }), prompts, warn, generate };
};

describe('draftShortTitle', () => {
  it('a text within the cap is already a title: no call, null (whitespace collapsed first)', async () => {
    const r = run({ text: '  a   short\n message  ', maxChars: 40 });
    expect(await r.promise).toBeNull();
    expect(r.generate).not.toHaveBeenCalled();
  });

  it('a longer text is drafted: ai-drafted with the model, and the prompt names the kind', async () => {
    for (const [kind, word] of [['chat', 'chat'], ['oped', 'op-ed'], ['debate', 'debate']] as const) {
      const r = run({ kind });
      expect(await r.promise).toEqual({ title: 'Licensing the largest AI models', provenance: 'ai-drafted', model: 'm' });
      expect(r.prompts[0]).toContain(word);
      expect(r.prompts[0]).toBe(topicTitlePrompt(LONG, kind, TITLE_MAX_CHARS));
    }
  });

  it('uses the cap it is given, in the prompt and in the cut', async () => {
    const r = run({ maxChars: 40, replies: [reply('Licensing the largest AI models and who holds that power over them')] });
    const out = await r.promise;
    expect(out?.provenance).toBe('ai-drafted');
    expect(out!.title.length).toBeLessThanOrEqual(40);
    expect(r.prompts[0]).toContain('at most 35 characters');
  });

  it('a draft over the cap gets ONE rewrite call; a usable rewrite wins', async () => {
    const r = run({ maxChars: 40, replies: [reply('Licensing the largest AI models and who holds that power over them all'), reply('Who should license big AI models')] });
    expect(await r.promise).toEqual({ title: 'Who should license big AI models', provenance: 'ai-drafted', model: 'm' });
    expect(r.generate).toHaveBeenCalledTimes(2);
    expect(r.prompts[1]).toBe(titleRewritePrompt('Licensing the largest AI models and who holds that power over them all', 'chat', 40));
  });

  it.each([
    ['a thrown call', undefined],
    ['a reply that is not JSON', 'not json at all'],
    ['a reply with a web address', JSON.stringify({ title: 'See https://example.org for the licensing story' })],
  ])('%s: an op-ed stores no short title, one WARN with the op-ed label (t/3039: never a cut)', async (_n, bad) => {
    const warn = vi.fn();
    const generate = bad === undefined ? vi.fn(async () => { throw new Error('boom'); }) : vi.fn(async () => bad);
    const out = await draftShortTitle({ kind: 'oped', text: LONG, maxChars: 50, model: 'm', generate, warn });
    expect(out).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('Op-ed title');
    expect(String(warn.mock.calls[0][2])).toContain('Storing no short title');
  });

  // t/2532: the op-ed cap is 80 (above the default 60). No test used a cap over 60, so edits that fall back to the default cap survived.
  it('op-ed path at cap 80: a 70-character reply is kept, whole, and the prompt asks for the 80-cap length', async () => {
    const title = 'Why licensing the largest AI models will not make them any safer for all';
    expect(title.length).toBeGreaterThan(60);
    expect(title.length).toBeLessThanOrEqual(80);
    const r = run({ kind: 'oped', maxChars: 80, replies: [reply(title)] });
    expect(await r.promise).toEqual({ title, provenance: 'ai-drafted', model: 'm' });
    expect(r.generate).toHaveBeenCalledTimes(1);
    expect(r.prompts[0]).toBe(topicTitlePrompt(LONG, 'oped', 80));
    expect(r.prompts[0]).not.toBe(topicTitlePrompt(LONG, 'oped', TITLE_MAX_CHARS));
  });

  it('op-ed path at cap 80: a reply over 80 is rewritten once with the 80 cap, and a text of 61-80 characters is already a title', async () => {
    const over = 'Why licensing the largest AI models will not make them any safer for anyone at all, ever';
    expect(over.length).toBeGreaterThan(80);
    const r = run({ kind: 'oped', maxChars: 80, replies: [reply(over), reply('Licensing will not make large AI models safer')] });
    expect(await r.promise).toMatchObject({ title: 'Licensing will not make large AI models safer', provenance: 'ai-drafted' });
    expect(r.prompts[1]).toBe(titleRewritePrompt(over, 'oped', 80));
    const seventy = 'x'.repeat(10).split('').map(() => 'wordy').join(' ').padEnd(70, 'y');
    const short = run({ kind: 'oped', maxChars: 80, text: seventy });
    expect(await short.promise).toBeNull();
    expect(short.generate).not.toHaveBeenCalled();
  });
  it('a title that exists already is never redrafted', async () => {
    const r = run({ existing: { title: 'Mine' } });
    expect(await r.promise).toBeNull();
    expect(r.generate).not.toHaveBeenCalled();
  });

  it.each([SHORT_TITLE_MIN_CAP - 1, SHORT_TITLE_MAX_CAP + 1, 45.5, Number.NaN])('refuses maxChars %s before any call', async (maxChars) => {
    const r = run({ maxChars });
    await expect(r.promise).rejects.toThrow(/maxChars/);
    expect(r.generate).not.toHaveBeenCalled();
  });
});

describe('a debate topic is unchanged by the extraction (t/2493)', () => {
  it('draftDebateTitle on a topic gives what draftShortTitle gives for the debate kind, with the debate WARN label', async () => {
    const warn = vi.fn();
    const viaDebate = await draftDebateTitle({ debateId: 'd', sourceType: 'topic', sourceRef: '', sourceContent: LONG, model: 'm', generate: async () => 'garbage', warn });
    const viaShort = await draftShortTitle({ kind: 'debate', text: LONG, model: 'm', generate: async () => 'garbage', warn: vi.fn() });
    expect(viaDebate).toEqual(viaShort);
    expect(viaDebate?.provenance).toBe('fallback');
    expect(warn.mock.calls[0][0]).toBe('Debate title');
    expect(String(warn.mock.calls[0][2])).toContain('Using the topic cut to');
  });
  it('the debate prompt of the shared function is the original one', () => {
    expect(topicTitlePrompt(LONG)).toBe(topicTitlePrompt(LONG, 'debate', 60));
    expect(topicTitlePrompt(LONG)).toContain('You write the heading of a debate that was started from one typed question or statement.');
    expect(topicTitlePrompt(LONG)).toContain('at most 55 characters for this topic');
    expect(titleRewritePrompt('x')).toContain('You shorten the heading of a debate.');
  });
});

// t/3039 (CL t/3039#11): the recheck's failures, as fixed replies.
describe('op-ed short titles are whole or absent (t/3039)', () => {
  const HEADLINE = 'The Dangerous Moral Blind Spot of the Artificial Superintelligence Ban';
  const oped = (...replies: string[]) => run({ kind: 'oped', maxChars: 48, text: `${HEADLINE}\n\nThe lede says AI and more.`, replies: replies.map(reply) });
  const LONG_DRAFT = 'The Dangerous Ban on Artificial Superintelligence Research';

  it('accepts a whole short rewrite such as "The ASI Ban" instead of cutting the draft', async () => {
    const r = oped(LONG_DRAFT, 'The ASI Ban');
    expect(await r.promise).toMatchObject({ title: 'The ASI Ban', provenance: 'ai-drafted' });
  });

  it.each([
    ['still over the cap', LONG_DRAFT],
    ['ends on a connective', 'The Dangerous Moral Ban on'],
    ['too short', 'The Ban'],
  ])('a rewrite that is %s gives no title', async (_n, rewrite) => {
    const r = oped(LONG_DRAFT, rewrite);
    expect(await r.promise).toBeNull();
    expect(r.warn).toHaveBeenCalledTimes(1);
  });

  it.each(['The Dangerous Ban on Artificial Intelligence', 'Why the AI Ban Is Dangerous', 'The A.I. Ban Is Dangerous'])(
    'rejects %s when the headline says neither', async (title) => {
      const r = oped(title);
      expect(await r.promise).toBeNull();
      expect(String(r.warn.mock.calls[0][1])).toContain('the headline does not');
    });

  it('accepts AI in the title when the headline says it', async () => {
    const r = run({ kind: 'oped', maxChars: 48, text: 'Stop Calling AI Bad Software. It is Our Fastest Route to Abundance.\n\nLede.', replies: [reply('AI Is Our Fastest Route to Abundance')] });
    expect(await r.promise).toMatchObject({ title: 'AI Is Our Fastest Route to Abundance' });
  });

  it('asks the draft to state what the article argues', () => {
    expect(topicTitlePrompt('x', 'oped', 48)).toContain('State what the article argues, not only the view it answers.');
  });
});
