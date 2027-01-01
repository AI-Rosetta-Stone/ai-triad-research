// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runPart, earlierParts, EARLIER_MAX_LINES, EARLIER_MAX_CHARS, type RunPartDeps } from './runPart.js';
import { splitDraft } from './parts.js';
import { parseDraftReply } from './reply.js';
import { draftCallCounts, draftFirstLookCounts, draftReasonsCounts, draftRelistCounts } from './callCount.js';
import { restoresAnswer } from './changes.js';
import { withoutAuthorWords } from './authorWords.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../../flight-recorder/index.js';
import { draftTurnPrompt, draftSummaryPrompt, draftFirstLookPrompt, draftSoulBlock, type SoulValues } from '../prompts/draftTest.js';
import { NO_ANECDOTE_RULE, PROMPT_WORD_LIMIT, MUST_CORE_BEHAVIORS } from '../prompts/shared-instructions.js';
import type { SpeakerId } from '../types/phase.js';
import type { TranscriptEntry } from '../types/session.js';
import type { DraftTest } from './types.js';

const DRAFT = 'A caseworker reviews every refusal.\n\nThe vendor keeps records.';
const CAMPS: SpeakerId[] = ['accelerationist', 'safetyist', 'skeptic'];
const QUOTE = 'reviews every refusal';
const SOUL: SoulValues = { value_hierarchy: ['{first value}', '{second value}'], epistemic_stance: ['{entry}'], boundaries: { hardcoded: ['{hardcoded boundary}'], softcoded: ['{softcoded boundary}'] } };

const none = JSON.stringify({ position: 'none', problems: [], fixes: [], notes: [], taxonomy_ids: [] });
const object = JSON.stringify({ position: 'objection', problems: [{ quote: QUOTE, what_goes_wrong: 'Review becomes a signature.', critic: 'auditors' }], fixes: [{ problem: 'N1', change: 'Require a written reason.', cost: 'Time.' }], notes: [], taxonomy_ids: ['saf-beliefs-001'] });
const agree = (...fix: string[]): string => JSON.stringify({ verdicts: fix.map(f => ({ fix: f, answer: 'accept' })), new_problems: [], new_fixes: [], taxonomy_ids: [] });

function setup(answer: (camp: SpeakerId, call: number) => string, signal?: AbortSignal): { deps: RunPartDeps; prompts: string[]; saved: DraftTest[] } {
  const prompts: string[] = [];
  const saved: DraftTest[] = [];
  let ids = 0;
  const deps: RunPartDeps = {
    camps: CAMPS.map(id => ({ id, viewpoint: `You argue as ${id}.`, soul: SOUL })),
    ask: async (prompt, camp) => { prompts.push(prompt); return answer(camp, prompts.length); },
    taxonomy: true,
    grounding: async () => '[saf-beliefs-001] Oversight decays.',
    matchAgainst: 'part',
    knownTaxonomyId: id => id === 'saf-beliefs-001',
    newId: () => `e${++ids}`,
    now: () => '2026-12-30T00:00:00Z',
    save: async test => { saved.push(test); },
    signal,
  };
  return { deps, prompts, saved };
}

const test_ = (): DraftTest => ({ parts: splitDraft(DRAFT), agenda: ['P1', 'P2'] });

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('runPart', () => {
  it('without taxonomy ideas selects no node and sends the same prompt less that block (t/3834)', async () => {
    const given = setup(() => none);
    await runPart(test_(), 'P1', [], given.deps);
    const { deps, prompts } = setup(() => none);
    const grounding = vi.fn(deps.grounding);
    Object.assign(deps, { taxonomy: false, grounding });
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(grounding).not.toHaveBeenCalled();
    const block = '\n\n=== TAXONOMY CONTEXT ===\n[saf-beliefs-001] Oversight decays.\n=== END TAXONOMY CONTEXT ===';
    expect(given.prompts[0]).toContain(block);
    expect(prompts).toEqual(given.prompts.map(prompt => prompt.replace(block, '')));
    expect(added[0].metadata).toMatchObject({ draft: { ideas_given: false } });
  });

  it('without taxonomy ideas drops a cited id and keeps the answer, warning with no draft text (t/3834)', async () => {
    const invented = JSON.stringify({ position: 'none', problems: [], fixes: [], notes: [], taxonomy_ids: [`saf-${QUOTE}`] });
    const { deps, prompts } = setup(() => invented);
    deps.taxonomy = false;
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(prompts).toHaveLength(3);
    expect(added[0]).toMatchObject({ type: 'statement', taxonomy_refs: [], metadata: { draft: { reply: { position: 'none', taxonomy_ids: [] } } } });
    const warnings = vi.mocked(console.warn).mock.calls.flat().join('\n');
    expect(warnings).toContain('dropped 1 taxonomy id(s)');
    expect(warnings).not.toContain(QUOTE);
  });

  it('ends after one round when every camp passes', async () => {
    const { deps, prompts } = setup(() => none);
    const { test, added } = await runPart(test_(), 'P1', [], deps);
    expect(prompts).toHaveLength(3);
    expect(test.parts[0]).toMatchObject({ state: 'done', entry_ids: ['e1', 'e2', 'e3'], debated_text: test.parts[0].text });
    expect(added.every(e => e.content === 'No objection to this part.')).toBe(true);
    expect(test.parts[1].state).toBe('not_started');
  });

  it('matches the nodes against the part or the draft, and saves which', async () => {
    for (const matchAgainst of ['part', 'draft'] as const) {
      const seen: string[] = [];
      const { deps } = setup(() => none);
      deps.matchAgainst = matchAgainst;
      deps.grounding = async (_camp, text) => { seen.push(text); return ''; };
      const { added } = await runPart(test_(), 'P2', [], deps);
      expect(seen[0]).toBe(matchAgainst === 'part' ? 'The vendor keeps records.' : DRAFT);
      expect(added[0].metadata).toMatchObject({ draft: { matched: matchAgainst } });
    }
  });

  it("matches a part's nodes under its section heading", async () => {
    const { deps } = setup(() => none);
    const seen: string[] = [];
    deps.grounding = async (_camp, matchText) => { seen.push(matchText); return ''; };
    const test: DraftTest = { parts: splitDraft('# Records\n\nThe vendor keeps records.\n\nThe agency reads them.'), agenda: ['P1', 'P2'] };
    await runPart(test, 'P2', [], deps);
    expect(test.parts[1].text).toBe('The agency reads them.');
    expect(seen[0]).toBe('# Records\nThe agency reads them.');
  });

  it('keeps a reply that cites a policy action the prompt offered, and files it as a policy (t/3892)', async () => {
    const cites = JSON.stringify({ position: 'none', problems: [], fixes: [], notes: [], taxonomy_ids: ['saf-beliefs-001', 'pol-1002'] });
    const { deps, prompts } = setup(() => cites);
    deps.grounding = async () => '[saf-beliefs-001] Oversight decays.\n[pol-1002] Grant temporary waivers.';
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(prompts).toHaveLength(3);
    expect(added[0]).toMatchObject({ type: 'statement', policy_refs: ['pol-1002'], metadata: { draft: { reply: { taxonomy_ids: ['saf-beliefs-001', 'pol-1002'] } } } });
    expect(added[0].taxonomy_refs).toEqual([{ node_id: 'saf-beliefs-001', relevance: '' }]);
  });

  it('refuses a reply that cites a policy action the prompt did not offer (t/3892)', async () => {
    const cites = JSON.stringify({ position: 'none', problems: [], fixes: [], notes: [], taxonomy_ids: ['pol-9999'] });
    const { deps, prompts } = setup(() => cites);
    deps.grounding = async () => '[pol-1002] Grant temporary waivers.';
    const { added } = await runPart(test_(), 'P1', [], deps);
    // Each camp is asked twice, and none gets a statement.
    expect(prompts).toHaveLength(6);
    expect(added.map(e => e.type)).toEqual(['system', 'system', 'system']);
  });

  it('shows every camp in a round the same list, and ends when a round adds nothing', async () => {
    const { deps, prompts } = setup((camp, call) => (call <= 3 ? (camp === 'safetyist' ? object : none) : camp === 'safetyist' ? agree() : agree('F1')));
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(prompts).toHaveLength(6);
    const lists = prompts.slice(3).map(p => p.split('=== THE LIST SO FAR ===')[1].split('=== END')[0]);
    expect(new Set(lists).size).toBe(1);
    expect(lists[0]).toContain('X1. On "reviews every refusal": Review becomes a signature. (raised by safetyist)');
    expect(lists[0]).toContain('F1. Change: Require a written reason.');
    expect(added[3].content).toBe('Accept: Require a written reason.');
    expect(added[1].taxonomy_refs).toEqual([{ node_id: 'saf-beliefs-001', relevance: '' }]);
  });

  it('retries once, saves a failed reply as failed, and does not let it end the part', async () => {
    const { deps, prompts } = setup((camp, call) => (camp === 'skeptic' && call <= 4 ? 'not json' : call <= 4 ? none : agree()));
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(added[2]).toMatchObject({ type: 'system', metadata: { draft: { camp: 'skeptic', round: 1, failed: 'not a JSON object' } } });
    expect(prompts.length).toBe(4 + 3);   // round 1 with a retry, then round 2 although nobody objected
  });

  it('stops after the rounds it was limited to, and calls the part stopped when there was more to say', async () => {
    const limited = setup(camp => (camp === 'safetyist' ? object : none));
    const result = await runPart(test_(), 'P1', [], { ...limited.deps, rounds: 1 });
    expect(limited.prompts).toHaveLength(3);
    expect(result.test.parts[0].state).toBe('stopped');

    const passed = setup(() => none);
    expect((await runPart(test_(), 'P1', [], { ...passed.deps, rounds: 1 })).test.parts[0].state).toBe('done');
  });

  it('stops between replies and continues with only the camps that have not answered', async () => {
    const control = new AbortController();
    const first = setup((_camp, call) => { if (call === 2) control.abort(); return none; }, control.signal);
    const stopped = await runPart(test_(), 'P1', [], first.deps);
    expect(stopped.test.parts[0]).toMatchObject({ state: 'stopped', entry_ids: ['e1', 'e2'] });

    const second = setup(() => none);
    second.deps.newId = () => 'e3';
    const done = await runPart(stopped.test, 'P1', stopped.added, second.deps);
    expect(second.prompts).toHaveLength(1);
    expect(second.prompts[0]).toContain('You argue as skeptic.');
    expect(done.test.parts[0]).toMatchObject({ state: 'done', entry_ids: ['e1', 'e2', 'e3'] });
  });

  it('runs a fixed part for at most two rounds, with replies and no changes', async () => {
    const fixedObject = JSON.stringify({ position: 'objection', problems: [{ quote: QUOTE, what_goes_wrong: 'Too slow.', reply: 'Staff are being hired.', unanswered: 'The backlog.' }], taxonomy_ids: [] });
    const { deps, prompts } = setup((_camp, call) => {
      if (call <= 3) return fixedObject;
      return JSON.stringify({ verdicts: [{ problem: 'X1', answer: 'does_not', leaves_open: 'Cost.' }], new_problems: [{ quote: 'every refusal', what_goes_wrong: `Another ${call}.`, reply: 'R.', unanswered: 'U.' }], taxonomy_ids: [] });
    });
    const test = test_();
    test.parts[0].fixed = true;
    await runPart(test, 'P1', [], deps);
    expect(prompts).toHaveLength(6);
    expect(prompts[4]).toContain('Reply: Staff are being hired.');
    expect(prompts[0]).not.toContain('"fixes"');
  });

  it('carries nothing the author typed into a prompt', async () => {
    const test = test_();
    test.parts[0].state = 'done';
    test.parts[0].problems = [{ id: 'X1', title: 't', quote: 'q', what: 'Seen before.', raised_by: [], entry_ids: [], fixes: [], answer: { kind: 'kept', reply: 'ZZREPLY', text: 'ZZTEXT' }, priority: 'ZZPRIORITY', owner: 'ZZOWNER' }];
    const { deps, prompts } = setup(() => none);
    await runPart(test, 'P2', [], deps);
    expect(prompts[0]).toContain('Seen before.');
    expect(prompts.join('')).not.toContain('ZZ');
  });
  it('stops, and asks again on Continue, when no camp gives a usable reply', async () => {
    const down = setup(() => { throw new Error('ZZ the service echoed the draft'); });
    const stopped = await runPart(test_(), 'P1', [], down.deps);
    expect(down.prompts).toHaveLength(6);   // one round, each camp with its retry
    expect(stopped.test.parts[0]).toMatchObject({ state: 'stopped', entry_ids: [] });
    expect(JSON.stringify(stopped.added)).not.toContain('ZZ');
    expect(vi.mocked(console.warn).mock.calls.join(' ')).not.toContain('ZZ');

    const up = setup(() => none);
    let ids = 3;
    up.deps.newId = () => `e${++ids}`;
    const done = await runPart(stopped.test, 'P1', stopped.added, up.deps);
    expect(up.prompts).toHaveLength(3);
    expect(done.test.parts[0]).toMatchObject({ state: 'done', entry_ids: ['e4', 'e5', 'e6'] });
  });

  it('keeps the words of the draft out of a rejected reply, its warning and its record', async () => {
    const bad = JSON.stringify({ position: 'objection', problems: [{ quote: 'ZZ not in the part', what_goes_wrong: 'x' }] });
    const { deps } = setup((camp) => (camp === 'skeptic' ? bad : none));
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(JSON.stringify(added)).not.toContain('ZZ');
    expect(vi.mocked(console.warn).mock.calls.join(' ')).not.toContain('ZZ');
  });

  it('starts again when the part is marked as one that cannot change', async () => {
    const control = new AbortController();
    const first = setup((_camp, call) => { if (call === 3) control.abort(); return object; }, control.signal);
    const stopped = await runPart(test_(), 'P1', [], first.deps);
    stopped.test.parts[0].fixed = true;
    const second = setup(() => none);
    let ids = 3;
    second.deps.newId = () => `e${++ids}`;
    const done = await runPart(stopped.test, 'P1', stopped.added, second.deps);
    expect(second.prompts).toHaveLength(3);
    expect(second.prompts[0]).not.toContain('=== THE LIST SO FAR ===');
    expect(done.test.parts[0]).toMatchObject({ entry_ids: ['e4', 'e5', 'e6'], debated_fixed: true });
  });

  it('writes what a debater says about its own problem into the statement', async () => {
    const own = JSON.stringify({ verdicts: [{ fix: 'F1', answer: 'accept' }], own: [{ problem: 'X1', removed_by: 'F1', missing: 'A deadline.' }], new_problems: [], new_fixes: [], taxonomy_ids: [] });
    const { deps, prompts } = setup((camp, call) => {
      if (call <= 3) return camp === 'safetyist' ? object : none;
      return camp === 'safetyist' ? own : agree('F1');
    });
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(prompts[3]).toContain('"own"');
    expect(added[4].content).toBe('My point "Review becomes a signature.": Require a written reason. would remove it. Still missing: A deadline.');
  });

  it('refuses a fixed part\'s problem with no honest reply', () => {
    const ctx = { kind: 'firstFixed' as const, part: DRAFT, toJudge: [], problemIds: [], ownIds: [], knownTaxonomyId: () => true };
    const raw = JSON.stringify({ position: 'objection', problems: [{ quote: QUOTE, what_goes_wrong: 'Too slow.', reply: 'R.' }] });
    expect(parseDraftReply(raw, ctx)).toMatchObject({ fault: expect.stringContaining('unanswered') });
  });

  it('gives every camp in a round the list as it stood when the round began, also after a stop', async () => {
    const newFix = JSON.stringify({ verdicts: [{ fix: 'F1', answer: 'accept' }], new_problems: [], new_fixes: [{ problem: 'X1', change: 'Publish the refusals monthly.' }], taxonomy_ids: [] });
    const control = new AbortController();
    // The accelerationist speaks first in round 2, adds a change, and the run is stopped.
    const first = setup((camp, call) => {
      if (call <= 3) return camp === 'safetyist' ? object : none;
      control.abort();
      return newFix;
    }, control.signal);
    const stopped = await runPart(test_(), 'P1', [], first.deps);
    expect(stopped.added).toHaveLength(4);

    const second = setup(() => agree('F1', 'F2'));
    let ids = 4;
    second.deps.newId = () => `e${++ids}`;
    await runPart(stopped.test, 'P1', stopped.added, second.deps);
    // The rest of round 2 must not see that change; round 3 does.
    expect(second.prompts[0]).not.toContain('Publish the refusals monthly.');
    expect(second.prompts[1]).not.toContain('Publish the refusals monthly.');
    expect(second.prompts[2]).toContain('F2. Change: Publish the refusals monthly.');
  });

  it('starts a stopped part again when its text has changed', async () => {
    const control = new AbortController();
    const first = setup((_camp, call) => { if (call === 2) control.abort(); return none; }, control.signal);
    const stopped = await runPart(test_(), 'P1', [], first.deps);
    stopped.test.parts[0].text = 'A caseworker reviews some refusals.';
    const second = setup(() => none);
    const done = await runPart(stopped.test, 'P1', stopped.added, second.deps);
    expect(second.prompts).toHaveLength(3);
    expect(done.test.parts[0].entry_ids).toHaveLength(3);
    expect(done.test.parts[0].entry_ids).toEqual(done.added.map(e => e.id));
    expect(done.test.parts[0].debated_text).toBe('A caseworker reviews some refusals.');
  });

  it('lists a change proposed twice in the same words once', async () => {
    const { deps, prompts } = setup((_camp, call) => (call <= 3 ? object : agree('F1')));
    await runPart(test_(), 'P1', [], deps);
    expect(prompts[3]).toContain('F1. Change: Require a written reason.');
    expect(prompts[3]).not.toContain('F2.');
    expect(prompts[3]).not.toContain('X2.');
  });
});

describe('a later turn with nothing to add', () => {
  it('is saved as a turn, but never as an empty statement', async () => {
    const { deps } = setup((camp, call) => (call <= 3 ? (camp === 'safetyist' ? object : none) : camp === 'safetyist' ? agree() : agree('F1')));
    const { added } = await runPart(test_(), 'P1', [], deps);
    expect(added.map(e => e.content)).toContain('Nothing to add.');
    expect(added.every(e => e.content.length > 0)).toBe(true);
  });
});

describe('a part debated again', () => {
  const answered = { id: 'X1', title: 't', quote: 'q', what: 'Seen before.', raised_by: [], entry_ids: [], fixes: [], answer: { kind: 'kept' as const, reply: 'ZZREPLY' }, owner: 'ZZOWNER' };
  const done = (over: object): DraftTest => {
    const test = test_();
    Object.assign(test.parts[0], { state: 'done', problems: [answered], debated_text: test.parts[0].text, checked_by: { model: 'm', same_family: true }, notes: [{ by: 'skeptic', quote: 'q', note: 'n', kind: 'contradiction', entry_ids: [] }], ...over });
    return test;
  };

  it('keeps the old problems, with the author\'s answers and the text they were about, and puts none in a prompt', async () => {
    const { deps, prompts } = setup(() => none);
    const { test } = await runPart(done({ debated_text: 'The old words.' }), 'P1', [], deps);
    expect(test.parts[0].earlier).toEqual([{ text: 'The old words.', problems: [answered], result: { positions: {}, checked_by: { model: 'm', same_family: true }, entry_ids: [] } }]);
    expect(test.parts[0].run).toBe(1);
    expect(test.parts[0].problems).toBeUndefined();
    expect(test.parts[0].checked_by).toBeUndefined();
    expect(test.parts[0].notes).toBeUndefined();
    expect(prompts.join('')).not.toContain('Seen before.');
  });

  it('keeps them when only the cannot-change mark changed, and when the new run gets no reply', async () => {
    const down = setup(() => { throw new Error('down'); });
    const { test } = await runPart(done({ fixed: true, state: 'stopped' }), 'P1', [], down.deps);
    expect(test.parts[0]).toMatchObject({ state: 'stopped' });
    expect(test.parts[0].earlier).toHaveLength(1);
  });

  it('clears the viewpoints left unlisted by the earlier run', async () => {
    const { deps } = setup(() => none);
    const { test } = await runPart(done({ unlisted_opposition: ['skeptic'] }), 'P1', [], deps);
    expect(test.parts[0]).not.toHaveProperty('unlisted_opposition');
  });

  it('adds to the list rather than replacing it', async () => {
    const before = { text: 'Older words.', problems: [answered] };
    const { deps } = setup(() => none);
    const { test } = await runPart(done({ earlier: [before] }), 'P1', [], deps);
    expect(test.parts[0].earlier).toHaveLength(2);
    expect(test.parts[0].earlier![0]).toBe(before);
  });

  it('keeps a result nobody objected in, so an older one is not taken for the last', async () => {
    const older = { text: 'Older words.', problems: [answered], result: { positions: {}, entry_ids: [] } };
    const { deps } = setup(() => none);
    const { test } = await runPart(done({ problems: [], earlier: [older] }), 'P1', [], deps);
    expect(test.parts[0].earlier!.filter(e => e.result).at(-1)).toMatchObject({ problems: [] });
  });

  it('still holds the last finished result after a retest is stopped and the words are changed again', async () => {
    const down = setup(() => { throw new Error('down'); });
    const first = await runPart(done({}), 'P1', [], down.deps);
    expect(first.test.parts[0].state).toBe('stopped');
    first.test.parts[0].text = `${first.test.parts[0].text} Changed again.`;
    const second = await runPart(first.test, 'P1', first.added, down.deps);
    expect(second.test.parts[0].earlier).toHaveLength(1);
    expect(second.test.parts[0].earlier![0].result).toBeDefined();
    expect(second.test.parts[0].run).toBe(2);
  });

  it('saves each reader\'s answer with the result, and what no listed problem carries', async () => {
    const { deps } = setup(camp => (camp === 'skeptic' ? object : none));
    const debated = await runPart(test_(), 'P1', [], deps);
    Object.assign(debated.test.parts[0], { problems: [{ ...answered, raised_by: ['safetyist'] }], unlisted_opposition: ['skeptic'] });
    debated.test.parts[0].text = `${debated.test.parts[0].text} Changed.`;
    const next = await runPart(debated.test, 'P1', debated.added, deps);
    expect(next.test.parts[0].earlier![0].result).toMatchObject({
      positions: { skeptic: 'objection', safetyist: 'objection', accelerationist: 'none' },
      unlisted_opposition: ['skeptic'], entry_ids: debated.test.parts[0].entry_ids,
    });
  });

  it('gets the answer back on undo only within the same run', async () => {
    const change = { id: 'c1', part_id: 'P1', before: 'a', after: 'b', problem_id: 'X1', at: '' };
    const debated = done({}).parts[0];
    expect(restoresAnswer(debated, change)).toBe(true);
    // The same id listed again after a retest is not taken for the same problem.
    const { deps } = setup(() => none);
    const again = (await runPart(done({}), 'P1', [], deps)).test.parts[0];
    expect(restoresAnswer({ ...again, problems: [answered] }, change)).toBe(false);
    expect(restoresAnswer({ ...again, problems: [answered] }, { ...change, run: again.run })).toBe(true);
    expect(restoresAnswer(debated, { ...change, problem_id: 'gone' })).toBe(false);
  });

  it('gives an AI reader no part of the change record', () => {
    const test = { ...done({}), changes: [{ id: 'c1', part_id: 'P1', before: 'ZZBEFORE', after: 'ZZAFTER', at: '' }] };
    const shown = withoutAuthorWords({ draft_test: { ...test, parts: [] } });
    expect(JSON.stringify(shown)).not.toContain('ZZ');
    expect(shown.draft_test).not.toHaveProperty('changes');
  });

  it('drops what the author typed from the earlier list too, for an AI reader', () => {
    const test = done({ problems: undefined, earlier: [{ text: 'Old.', problems: [answered] }] });
    expect(JSON.stringify(withoutAuthorWords({ draft_test: test }))).not.toContain('ZZ');
  });
});

describe('draft call counts', () => {
  it('gives the fewest, the most and the ceiling for the named parts, from the number of debaters', () => {
    const test = test_();
    expect(draftCallCounts(test, ['P1'], 3)).toEqual({ fewest: 3, most: 14, ceiling: 28 });
    expect(draftCallCounts(test, ['P1'], 5)).toEqual({ fewest: 5, most: 22, ceiling: 44 });
    test.parts[1].fixed = true;
    expect(draftCallCounts(test, ['P2'], 5)).toEqual({ fewest: 5, most: 17, ceiling: 34 });
    expect(draftCallCounts(test, ['P1', 'P2', 'P9'], 3)).toEqual({ fewest: 6, most: 25, ceiling: 50 });
    expect(draftRelistCounts(3)).toEqual({ fewest: 1, most: 5, ceiling: 10 });
    expect(draftReasonsCounts(2)).toEqual({ fewest: 1, most: 2, ceiling: 4 });
    expect(draftReasonsCounts(0)).toEqual({ fewest: 0, most: 0, ceiling: 0 });
    expect(draftFirstLookCounts(4)).toEqual({ fewest: 4, most: 4, ceiling: 8 });
  });

  it('is never below what a run of the rounds makes', async () => {
    const { deps, prompts } = setup(() => 'not json');
    await runPart(test_(), 'P1', [], deps);
    expect(prompts.length).toBeLessThanOrEqual(draftCallCounts(test_(), ['P1'], deps.camps.length).ceiling);
  });
});

describe('parseDraftReply', () => {
  const ctx = { kind: 'later' as const, part: DRAFT, toJudge: ['F1', 'F2'], problemIds: ['X1'], ownIds: ['X1'], knownTaxonomyId: (id: string) => id === 'saf-beliefs-001' };
  const later = (over: object): string => JSON.stringify({ verdicts: [{ fix: 'F1', answer: 'accept' }, { fix: 'F2', answer: 'accept' }], new_problems: [], new_fixes: [], taxonomy_ids: [], ...over });
  const faultOf = (over: object): string | undefined => { const r = parseDraftReply(later(over), ctx); return 'fault' in r ? r.fault : undefined; };

  it('keeps the reply\'s words out of the flight recorder when it cannot be read', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as unknown as Parameters<typeof setGlobalRecorder>[0]);
    try {
      expect(parseDraftReply('{"position": ZZDRAFTWORDS and then some trailing text', ctx)).toEqual({ fault: 'not a JSON object' });
      expect(record).toHaveBeenCalled();
      expect(JSON.stringify(record.mock.calls)).not.toContain('ZZ');
    } finally {
      clearGlobalRecorder();
    }
  });

  it('takes a reply that passes every check', () => {
    expect(faultOf({})).toBeUndefined();
  });

  it('refuses a quote that is not in the part', () => {
    expect(faultOf({ new_problems: [{ quote: 'reviews every approval', what_goes_wrong: 'x' }] })).toContain('not in the part');
  });

  it('refuses a reply that leaves a listed item unanswered', () => {
    expect(faultOf({ verdicts: [{ fix: 'F1', answer: 'accept' }] })).toBe('no answer on F2');
  });

  it('refuses an unknown taxonomy id', () => {
    expect(faultOf({ taxonomy_ids: ['saf-beliefs-999'] })).toBe('an unknown taxonomy id');
  });

  it('refuses a statement over the word limit', () => {
    expect(faultOf({ new_fixes: [{ problem: 'X1', change: 'word '.repeat(PROMPT_WORD_LIMIT) }] })).toContain('over the limit');
  });
});

describe('draftTurnPrompt', () => {
  it('carries the approved blocks word for word, and one length limit', () => {
    const page = readFileSync(path.join(__dirname, 'approvedWording.md'), 'utf8').replace(/\r\n/g, '\n');
    const blocks = [...page.matchAll(/```\n([\s\S]*?)\n```/g)].map(m => m[1]);
    const kinds = ['first', 'firstFixed', 'later', 'laterFixed'] as const;
    expect(blocks).toHaveLength(kinds.length + 4);
    const summary = (fixed: boolean): string => draftSummaryPrompt({ partId: 'P2', part: 'p', fixed, statements: [] });
    expect(summary(false)).toContain(blocks[kinds.length + 2].replace('{part_number}', '2'));
    // For a part that cannot change the page gives the two lines that differ.
    for (const line of blocks[kinds.length + 3].split('\n')) expect(summary(true)).toContain(line);
    expect(summary(true)).toContain('Do not add a problem, a reply or a detail');
    expect(draftFirstLookPrompt({ viewpoint: 'v', soul: SOUL, grounding: 'g', numberedParts: 'PART 1' })).toContain(blocks[kinds.length + 1]);
    // The soul block: the page shows placeholders and an ellipsis where a list runs on.
    expect(draftSoulBlock(SOUL)).toBe(blocks[kinds.length].replace(/\n…/g, ''));
    kinds.forEach((kind, i) => {
      const prompt = draftTurnPrompt({ kind, partId: 'P2', viewpoint: 'v', soul: SOUL, draft: 'd', part: 'p', grounding: 'g', earlier: '' });
      expect(prompt).toContain(blocks[i].replaceAll('{part_number}', '2'));
      expect(prompt).not.toContain(`${PROMPT_WORD_LIMIT} words`);
    });
  });

  it('takes the shared rule from the debate prompts', () => {
    const prompt = draftTurnPrompt({ kind: 'first', partId: 'P2', viewpoint: 'v', soul: SOUL, draft: 'd', part: 'p', grounding: 'g', earlier: '' });
    expect(prompt).toContain(NO_ANECDOTE_RULE);
    expect(MUST_CORE_BEHAVIORS).toContain(NO_ANECDOTE_RULE);
    expect(prompt).toContain('part 2 of');
    expect(prompt).not.toContain('EARLIER PARTS');
  });
});

describe('the length of EARLIER PARTS (t/3911)', () => {
  // One earlier part per entry of `sizes`, each with one problem per size; a line is `T<n>: <what>` of that many characters.
  const agenda = (...sizes: number[][]): DraftTest => {
    const parts = sizes.map((lines, i) => ({
      id: `E${i}`, title: `T${i}`, text: 'x', state: 'done' as const, entry_ids: [],
      problems: lines.map((size, j) => ({ id: `E${i}-${j}`, what: `${i}.${j} `.padEnd(size - `T${i}: `.length, 'x'), fixes: [] })),
    }));
    return { parts: parts as unknown as DraftTest['parts'], agenda: [...parts.map(p => p.id), 'NOW'] };
  };
  const sent = (test: DraftTest) => {
    const { text, leftOut } = earlierParts(test, 'NOW');
    return { lines: text ? text.split('\n').map(l => l.split(' ')[1]) : [], chars: text.length, leftOut };
  };

  it('sends a short list unchanged, in agenda order', () => {
    expect(earlierParts(agenda([10, 10], [10]), 'NOW')).toEqual({ text: 'T0: 0.0 xx\nT0: 0.1 xx\nT1: 1.0 xx', leftOut: 0 });
  });

  it('lists only the parts before this one, not its own or later ones', () => {
    expect(earlierParts(agenda([10], [10], [10]), 'E1')).toEqual({ text: 'T0: 0.0 xx', leftOut: 0 });
  });

  it('sends exactly the line limit, and one over drops the furthest line', () => {
    const full = sent(agenda(Array(EARLIER_MAX_LINES).fill(20)));
    expect([full.lines.length, full.leftOut]).toEqual([EARLIER_MAX_LINES, 0]);
    const over = sent(agenda([20], Array(EARLIER_MAX_LINES).fill(20)));
    expect([over.lines.length, over.leftOut, over.lines[0]]).toEqual([EARLIER_MAX_LINES, 1, '1.0']);
  });

  it('sends exactly the character limit, and one over leaves the whole line out', () => {
    expect(sent(agenda([4000], [EARLIER_MAX_CHARS - 4001]))).toEqual({ lines: ['0.0', '1.0'], chars: EARLIER_MAX_CHARS, leftOut: 0 });
    expect(sent(agenda([4000], [EARLIER_MAX_CHARS - 4000]))).toEqual({ lines: ['1.0'], chars: EARLIER_MAX_CHARS - 4000, leftOut: 1 });
  });

  it('stops at the first line that does not fit, even if a further one would', () => {
    expect(sent(agenda([10], [7000], [3000])).lines).toEqual(['2.0']);
  });

  it('says how many lines were left out, without their text', async () => {
    vi.mocked(console.warn).mockClear();
    const earlier = agenda(Array(EARLIER_MAX_LINES + 2).fill(20));
    const test = test_();
    const { deps, prompts } = setup(() => none);
    await runPart({ parts: [...earlier.parts, ...test.parts], agenda: [...earlier.parts.map(p => p.id), 'P1'] }, 'P1', [], deps);
    const warnings = vi.mocked(console.warn).mock.calls.flat().join(' ');
    expect(warnings).toContain('P1: 2 line(s) from earlier parts not sent');
    expect(warnings).not.toContain('xxx');
    // What the model is sent is the limited list: the two furthest lines are gone, the next one is there.
    for (const prompt of prompts) {
      expect(prompt).not.toContain('T0: 0.0 ');
      expect(prompt).not.toContain('T0: 0.1 ');
      expect(prompt).toContain('T0: 0.2 ');
    }
    expect(prompts).toHaveLength(3);
  });
});
