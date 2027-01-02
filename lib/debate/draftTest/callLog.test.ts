// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranscriptEntry } from '../types/session.js';
import type { DraftCallRecord } from '../types/diagnostics.js';
import { splitDraft } from './parts.js';
import { runPart, type RunPartDeps } from './runPart.js';
import { CALLS_WARN_BYTES, addDraftCall, draftCallPrompt, startCall, type DraftCallLog } from './callLog.js';

const TEXT = 'The vendor keeps records. Fines apply.';
const NONE = '{"position":"none","problems":[],"taxonomy_ids":[]}';
const camp: RunPartDeps['camps'][number] = { id: 'skeptic' as const, viewpoint: 'Skeptic', soul: { value_hierarchy: ['a'], epistemic_stance: ['b'], boundaries: { hardcoded: ['c'], softcoded: ['d'] } } };

function deps(answers: (string | Error)[], record: RunPartDeps['record']): RunPartDeps {
  let n = 0;
  return {
    camps: [camp], taxonomy: false, grounding: async () => '', matchAgainst: 'part', knownTaxonomyId: () => true,
    newId: () => `e${++n}`, now: () => 'now', save: async () => {}, record,
    ask: async () => { const next = answers.shift()!; if (next instanceof Error) throw next; return next; },
  };
}

describe('a record of each try (t/3990)', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const debate = async (answers: (string | Error)[], record: RunPartDeps['record']): Promise<TranscriptEntry[]> =>
    (await runPart({ parts: splitDraft(TEXT), agenda: ['P1'] }, 'P1', [], deps(answers, record))).added;

  it('keeps a failed call and an unused answer, and links the used one to its entry', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls: Omit<DraftCallRecord, 'model'>[] = [];
    await debate([new TypeError('the draft'), 'not json'], c => { calls.push(c); });
    const added = await debate([NONE], c => { calls.push(c); });
    expect(calls.map(c => [c.step, c.part_id, c.try, c.answer, c.unused, c.entry_id])).toEqual([
      ['turn', 'P1', 1, undefined, 'the AI call failed (TypeError)', undefined],
      ['turn', 'P1', 2, 'not json', 'not a JSON object', undefined],
      ['turn', 'P1', 1, NONE, undefined, added[0].id],
    ]);
    for (const c of calls) expect(c.prompt).toContain(TEXT);
  });

  it('warns, without the record, and goes on when it cannot be saved', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const added = await debate([NONE], () => { throw new RangeError(TEXT); });
    expect(added[0].type).toBe('statement');
    expect(warn.mock.calls.flat().join(' ')).toContain('was not saved');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('vendor');
  });

  it('keeps each block of the prompts once and gives every prompt back word for word', () => {
    const call = (prompt: string): DraftCallRecord => ({ step: 'turn', try: 1, model: 'm', started_at: 't', ms: 1, prompt });
    const prompts = ['You argue.\n\nDRAFT\n\nReply.', 'You object.\n\nDRAFT\n\n\n\nReply.\n'];
    const log = prompts.reduce<DraftCallLog>((made, p) => addDraftCall(made, call(p)), {});
    expect(log.draft_calls!.map(c => draftCallPrompt(log, c))).toEqual(prompts);
    expect(log.draft_prompt_blocks!.filter(b => b === 'DRAFT')).toHaveLength(1);
  });

  it('warns once, without the text, when the saved calls pass the size', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const call: DraftCallRecord = { step: 'turn', try: 1, model: 'm', started_at: 't', ms: 1, prompt: 'p', answer: 'ZZ'.repeat(CALLS_WARN_BYTES / 4) };
    const one = addDraftCall<DraftCallLog>({}, call);
    expect(warn).not.toHaveBeenCalled();
    addDraftCall(addDraftCall(addDraftCall(one, call), call), call);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).not.toContain('ZZ');
  });

  it('times the try', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-01T00:00:00Z') });
    const calls: Omit<DraftCallRecord, 'model'>[] = [];
    const ended = startCall(c => { calls.push(c); }, { step: 'check', try: 1, prompt: 'p' });
    vi.advanceTimersByTime(1500);
    await ended({ answer: '[]' });
    vi.useRealTimers();
    expect(calls[0]).toMatchObject({ started_at: '2027-01-01T00:00:00.000Z', ms: 1500 });
  });
});
