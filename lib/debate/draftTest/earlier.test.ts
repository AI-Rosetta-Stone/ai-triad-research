// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readSavedLists, withEarlierLists } from './earlier.js';
import { splitDraft } from './parts.js';
import { runPart, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftProblem, DraftTest } from './types.js';

const DRAFT = 'Developers publish a safety plan.\n\nThe plan names the tests that were run.';
const problem = { id: 'P1-1', quote: 'safety plan', what: 'No date is set.', raised_by: ['skeptic'], entry_ids: ['e1'], fixes: [{ id: 'P1-1-F1', text: 'Name a date.' }] } as unknown as DraftProblem;

async function firstPrompts(test: DraftTest): Promise<string[]> {
  const prompts: string[] = [];
  const deps: RunPartDeps = {
    camps: [{ id: 'skeptic', viewpoint: 'You argue as a skeptic.', soul: { value_hierarchy: ['v'], epistemic_stance: ['e'], boundaries: { hardcoded: ['h'], softcoded: ['s'] } } } as unknown as RunPartDeps['camps'][number]],
    ask: async prompt => { prompts.push(prompt); return '{"position":"none","problems":[],"taxonomy_ids":[]}'; },
    taxonomy: false, grounding: async () => '', matchAgainst: 'part', knownTaxonomyId: () => true, rounds: 1,
    newId: () => 'e', now: () => 't', save: async () => {},
  };
  await runPart(test, 'P2', [], deps);
  return prompts;
}

describe('earlier parts for the command (t/3894)', () => {
  let out: string;
  const fresh = (): DraftTest => ({ parts: splitDraft(DRAFT), agenda: ['P1', 'P2'] });
  const save = (run: string, parts: DraftPart[]): void => {
    fs.mkdirSync(path.join(out, run), { recursive: true });
    fs.writeFileSync(path.join(out, run, 'session.json'), JSON.stringify({ draft_test: { parts, agenda: parts.map(p => p.id) } }));
  };
  beforeEach(() => { out = fs.mkdtempSync(path.join(os.tmpdir(), 'earlier-')); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { fs.rmSync(out, { recursive: true, force: true }); vi.restoreAllMocks(); });

  it('sends the prompts the app sends for part 2 after the same results on part 1', async () => {
    const [first, second] = splitDraft(DRAFT);
    // The app holds part 1 with its list on the draft it is running part 2 of.
    const app: DraftTest = { parts: [{ ...first, state: 'done', problems: [problem] }, second], agenda: ['P1', 'P2'] };
    // The command saved part 1 from another run, under another id and with the parts file's id as its title.
    save('ga-1-part', [{ ...first, id: 'P7', title: 'ga-1', problems: [problem] }]);
    const filled = withEarlierLists(fresh(), 'P2', readSavedLists([out]), p => splitDraft(p.text)[0].title);
    expect(filled.used).toEqual(['P1']);
    const sent = await firstPrompts(filled.test);
    expect(sent).toEqual(await firstPrompts(app));
    expect(sent[0]).toContain('=== EARLIER PARTS ===');
    expect(await firstPrompts(fresh())).not.toEqual(sent);
  });

  it('puts a saved part that comes later in the document before the one being run', () => {
    const [first, second] = splitDraft(DRAFT);
    const filled = withEarlierLists(fresh(), 'P1', [{ ...second, problems: [problem] }, { ...first, problems: [problem] }], p => p.title);
    expect(filled.used).toEqual(['P2']);
    expect(filled.test.agenda).toEqual(['P2', 'P1']);
    expect(filled.test.parts[0].problems).toBeUndefined();
  });

  it('refuses a folder that is not there, and lists that are for no other part', () => {
    expect(() => readSavedLists([path.join(out, 'missing')])).toThrow(/no folder/);
    save('empty', splitDraft(DRAFT));
    expect(() => withEarlierLists(fresh(), 'P2', readSavedLists([out]), p => p.title)).toThrow(/No saved list/);
  });
});
