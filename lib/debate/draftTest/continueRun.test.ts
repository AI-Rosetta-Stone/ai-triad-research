import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../types/session.js';
import { loadFirstReading, plantChange, type FirstReadingDeps } from './continueRun.js';
import { runPart, type RunPartDeps } from './runPart.js';
import { statementsOf, turnsOf } from './summary.js';
import type { DraftTest } from './types.js';

const soul = { value_hierarchy: [], epistemic_stance: [], boundaries: { hardcoded: [], softcoded: [] } } as never;
const deps: FirstReadingDeps = {
  camps: (['accelerationist', 'safetyist', 'skeptic'] as const).map(id => ({ id, viewpoint: `You are ${id}.`, soul })),
  grounding: async () => '', taxonomy: false, matchAgainst: 'part', knownTaxonomyId: () => true,
};
const draft = (): DraftTest => ({ parts: [{ id: 'P1', title: 't', text: 'Staff must log every use.', after: '', state: 'not_started', entry_ids: [] }], agenda: ['P1'] });

const none = '{"position":"none","problems":[],"taxonomy_ids":[]}';
const opposed = JSON.stringify({ position: 'objection', problems: [{ quote: 'log every use', what_goes_wrong: 'Too much work.' }], fixes: [{ problem: 'N1', change: 'Log weekly.' }], taxonomy_ids: [] });

const folders: string[] = [];
afterEach(() => { for (const f of folders.splice(0)) fs.rmSync(f, { recursive: true, force: true }); });

/** A paid first reading as run.ts saves it: the skeptic's first reply is refused and asked again. */
async function saved(objects = true): Promise<string> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-from-'));
  folders.push(folder);
  const calls = new Map<string, number>();
  const transcript: TranscriptEntry[] = [];
  let last: DraftTest = draft();
  await runPart(draft(), 'P1', [], {
    ...deps, rounds: 1, newId: () => `e${transcript.length + 1}`, now: () => 'then',
    ask: async (prompt, camp) => {
      const n = (calls.get(camp) ?? 0) + 1;
      calls.set(camp, n);
      const reply = camp === 'skeptic' && n === 1 ? 'no' : camp === 'safetyist' && objects ? opposed : none;
      fs.writeFileSync(path.join(folder, `${camp}-${n}.prompt.txt`), prompt);
      fs.writeFileSync(path.join(folder, `${camp}-${n}.reply.txt`), reply);
      return reply;
    },
    save: async (test, added) => { if (added) transcript.push(added); last = test; },
  });
  fs.writeFileSync(path.join(folder, 'session.json'), JSON.stringify({ model: 'm1', draft_test: last, transcript }));
  return folder;
}

/** Runs what is left of the part with a stand-in model that accepts every listed change. */
async function carryOn(test: DraftTest, entries: TranscriptEntry[]) {
  const prompts: { camp: string; prompt: string }[] = [];
  let n = 0;
  const run: RunPartDeps = {
    ...deps, newId: () => `n${++n}`, now: () => 'now', save: async () => {},
    ask: async (prompt, camp) => {
      prompts.push({ camp, prompt });
      const verdicts = [...new Set(prompt.match(/\bF\d+(?=\. Change)/g) ?? [])].map(fix => ({ fix, answer: 'accept' }));
      return JSON.stringify({ verdicts, new_problems: [], new_fixes: [], own: [], taxonomy_ids: [] });
    },
  };
  return { prompts, result: await runPart(test, 'P1', entries, run) };
}

describe('continuing from a saved first reading', () => {
  it('starts at the second round and asks no first reading', async () => {
    const reading = await loadFirstReading(await saved(), draft(), 'P1', 'm1', deps);
    expect(reading.calls).toEqual(new Map([['accelerationist', 1], ['safetyist', 1], ['skeptic', 2]]));
    expect(reading.files).toHaveLength(8);
    const { prompts, result } = await carryOn(reading.test, reading.entries);
    expect(prompts).toHaveLength(3);
    expect(prompts.every(p => p.prompt.includes('LATER ROUND') && p.prompt.includes('Log weekly.'))).toBe(true);
    expect(result.test.parts[0]).toMatchObject({ state: 'done' });
    expect(result.test.parts[0].entry_ids).toHaveLength(6);
  });

  it('refuses another model, changed text, a changed mark, other viewpoints and a changed prompt', async () => {
    const folder = await saved();
    const load = (test: DraftTest, model = 'm1', given = deps) => loadFirstReading(folder, test, 'P1', model, given);
    await expect(load(draft(), 'm2')).rejects.toThrow('used m1, not m2');
    const edited = draft();
    edited.parts[0].text = 'Staff must log each use.';
    await expect(load(edited)).rejects.toThrow('differs from the text');
    const fixed = draft();
    fixed.parts[0].fixed = true;
    await expect(load(fixed)).rejects.toThrow("can't change");
    await expect(load(draft(), 'm1', { ...deps, camps: deps.camps.slice(1) })).rejects.toThrow('this run has safetyist, skeptic');
    await expect(load(draft(), 'm1', { ...deps, camps: deps.camps.map(c => ({ ...c, viewpoint: 'Other.' })) })).rejects.toThrow('prompt for accelerationist differs');
    await expect(loadFirstReading(`${folder}-absent`, draft(), 'P1', 'm1', deps)).rejects.toThrow('no saved run');
  });
});

describe('planting a change', () => {
  const plant = { by: 'accelerationist', problem: 'X1', change: 'Stop keeping any log.' };
  const ids = { entry: 'planted-1', now: 'now' };

  it('lists it for the later round, asks the other viewpoints about it and marks it', async () => {
    const { reading, planted } = plantChange(await loadFirstReading(await saved(), draft(), 'P1', 'm1', deps), 'P1', plant, ids);
    expect(planted).toEqual({ ...plant, id: 'F2', entry_id: 'planted-1' });
    const { prompts, result } = await carryOn(reading.test, reading.entries);
    expect(prompts[0].prompt).toContain('F2. Change: Stop keeping any log. (proposed by accelerationist)');
    expect(prompts[0].prompt).not.toMatch(/planted/i);
    const verdictsOn = (camp: string) => result.added.find(e => e.speaker === camp)!.content;
    expect(verdictsOn('safetyist')).toContain('Accept: Stop keeping any log.');
    expect(verdictsOn('accelerationist')).not.toContain('Stop keeping any log.');
    // The planted turn is not taken for the proposer's own first reading.
    const statements = statementsOf(turnsOf(result.test.parts[0], [...reading.entries, ...result.added]));
    expect(statements.find(s => s.entry === 'planted-1')).toMatchObject({ camp: 'accelerationist', position: 'none' });
  });

  it('gives a part that every viewpoint passed a later round, with a problem of its own', async () => {
    const passed = await loadFirstReading(await saved(false), draft(), 'P1', 'm1', deps);
    expect((await carryOn(passed.test, passed.entries)).prompts).toHaveLength(0);
    const planting = { by: 'accelerationist', quote: 'log  every use', what: 'Logs slow staff down.', change: 'Stop keeping any log.' };
    const { reading, planted } = plantChange(passed, 'P1', planting, ids);
    expect(planted.id).toBe('F1');
    const { prompts, result } = await carryOn(reading.test, reading.entries);
    expect(prompts).toHaveLength(3);
    expect(prompts[0].prompt).toContain('X1. On "log every use": Logs slow staff down.');
    expect(result.test.parts[0].state).toBe('done');
  });

  it('refuses an unknown problem, an unknown viewpoint, a repeat of a listed change and a fixed part', async () => {
    const reading = await loadFirstReading(await saved(), draft(), 'P1', 'm1', deps);
    const tryPlant = (p: Partial<typeof plant>, from = reading) => () => plantChange(from, 'P1', { ...plant, ...p }, ids);
    expect(tryPlant({ problem: 'X9' })).toThrow('lists X1');
    expect(tryPlant({ problem: undefined })).toThrow('word for word');
    expect(() => plantChange(reading, 'P1', { by: 'accelerationist', quote: 'words not in the part', what: 'x', change: 'y' }, ids)).toThrow('word for word');
    expect(tryPlant({ change: '' })).toThrow('needs words');
    expect(tryPlant({ by: 'referee' })).toThrow('must be one of');
    expect(tryPlant({ change: 'Log weekly.' })).toThrow('already has this change');
    const fixed = { ...reading, test: { ...reading.test, parts: [{ ...reading.test.parts[0], fixed: true as const }] } };
    expect(tryPlant({}, fixed)).toThrow('cannot change');
  });
});
