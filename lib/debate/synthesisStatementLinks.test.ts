// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/847 (spec docs/ux/debate-synthesis-v2.md §13.9): each side of a dispute names the statement where the camp
// said it. The model sees `[S<n>]` labels and returns `entry_id: "S<n>"`; the engine keeps it only as that
// camp's real entry id, the builder exposes it, and the brief prints `(statement S<n>)`.

import { describe, it, expect, vi } from 'vitest';
import { linkPositionsToStatements, type StatementRef } from './synthesisLinks.js';
import { runSynthesisPhases } from './synthesisPhases.js';
import { formatRecentTranscript } from './helpers.js';
import { synthExtractPrompt } from './prompts/synthesis.js';
import { buildSynthesisView } from './synthesisView.js';
import { synthesisBrief, synthesisBriefLines } from './synthesisBrief.js';
import type { TranscriptEntry } from './types.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the synthesis view takes the topic's camps (condition 1)
const entry = (id: string, speaker: string, content: string, type = 'statement'): TranscriptEntry =>
  ({ id, speaker, content, type, timestamp: '2026-11-30T00:00:00Z', taxonomy_refs: [] }) as unknown as TranscriptEntry;

// S1 system, S2 accelerationist, S3 safetyist, S4 skeptic, S5 accelerationist
const TRANSCRIPT: TranscriptEntry[] = [
  entry('u-sys', 'system', 'Debate begins', 'system'),
  entry('u-acc1', 'accelerationist', 'Speed wins.', 'opening'),
  entry('u-saf1', 'safetyist', 'Caution first.', 'opening'),
  entry('u-skp1', 'skeptic', 'Neither is shown.'),
  entry('u-acc2', 'accelerationist', 'Pauses cede ground.'),
];
const REFS: StatementRef[] = TRANSCRIPT.map(e => ({ id: e.id, speaker: e.speaker }));

const dispute = (positions: Record<string, unknown>[]) => [{ id: 'd1', point: 'Pause or not', positions }];

describe('linkPositionsToStatements', () => {
  it('keeps a label naming a statement by that camp, stored as the real entry id', () => {
    const ds = dispute([{ pover: 'accelerationist', stance: 'No pause', entry_id: 'S5' }, { pover: 'safetyist', stance: 'Pause', entry_id: '[S3]' }]);
    const warn = vi.fn();
    expect(linkPositionsToStatements(ds, REFS, warn)).toEqual({ total: 2, kept: 2, dropped: 0 });
    expect(ds[0].positions.map(p => p.entry_id)).toEqual(['u-acc2', 'u-saf1']);
    expect(warn).not.toHaveBeenCalled();
  });

  it("drops another camp's statement, an unknown one and a non-label, one WARN each naming dispute and camp", () => {
    const ds = dispute([
      { pover: 'accelerationist', stance: 'a', entry_id: 'S3' },
      { pover: 'safetyist', stance: 'b', entry_id: 'S99' },
      { pover: 'skeptic', stance: 'c', entry_id: 'u-skp1' },
    ]);
    const warn = vi.fn();
    expect(linkPositionsToStatements(ds, REFS, warn)).toEqual({ total: 3, kept: 0, dropped: 3 });
    expect(ds[0].positions.every(p => !('entry_id' in p))).toBe(true);
    expect(warn).toHaveBeenCalledTimes(3);
    const problems = warn.mock.calls.map(c => c[1] as string);
    expect(problems[0]).toMatch(/dispute d1, camp accelerationist: .*is a statement by safetyist/);
    expect(problems[1]).toMatch(/dispute d1, camp safetyist: .*names no statement/);
    expect(problems[2]).toMatch(/dispute d1, camp skeptic: .*is not a statement id/);
  });

  it('drops a label pointing at a system entry (no camp said it)', () => {
    const ds = dispute([{ pover: 'safetyist', stance: 'x', entry_id: 'S1' }]);
    expect(linkPositionsToStatements(ds, REFS).dropped).toBe(1);
  });

  it('treats a null entry_id as absent: not counted, no WARN, and the builder shows no link', () => {
    const ds = dispute([{ pover: 'safetyist', stance: 'x', entry_id: null }]);
    const warn = vi.fn();
    expect(linkPositionsToStatements(ds, REFS, warn)).toEqual({ total: 0, kept: 0, dropped: 0 });
    expect(warn).not.toHaveBeenCalled();
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: { areas_of_disagreement: ds }, debaters: ['safetyist'], transcriptIds: REFS.map(r => r.id) });
    expect(view.disputes[0].positions[0].sourceEntryId).toBeUndefined();
  });

  it('leaves positions with no entry_id alone and does not WARN (old debates)', () => {
    const ds = dispute([{ pover: 'safetyist', stance: 'x' }]);
    const warn = vi.fn();
    expect(linkPositionsToStatements(ds, REFS, warn)).toEqual({ total: 0, kept: 0, dropped: 0 });
    expect(ds[0].positions[0]).toEqual({ pover: 'safetyist', stance: 'x' });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('statement labels in the prompt', () => {
  it('formatRecentTranscript labels by full-transcript position only when asked', () => {
    const labelled = formatRecentTranscript(TRANSCRIPT, BUILTIN_AI_CONTEXT, 50, undefined, { statementLabels: true });
    expect(labelled).toContain('[S2] ');
    expect(labelled).toContain('[S5] ');
    expect(labelled).not.toContain('[S1]'); // the system entry is skipped but still counted
    expect(formatRecentTranscript(TRANSCRIPT, BUILTIN_AI_CONTEXT, 50)).not.toMatch(/\[S\d+\]/);
  });

  it('synthExtractPrompt asks for entry_id only when statement ids are shown', () => {
    expect(synthExtractPrompt(BUILTIN_AI_CONTEXT, 'Q?', 't', undefined, undefined, true)).toMatch(/"entry_id": "S4"/);
    const plain = synthExtractPrompt(BUILTIN_AI_CONTEXT, 'Q?', 't');
    expect(plain).not.toContain('entry_id');
    expect(plain).not.toContain('STATEMENT IDS');
  });
});

describe('runSynthesisPhases with transcriptEntries', () => {
  const extract = JSON.stringify({
    areas_of_disagreement: [{ point: 'Pause or not', positions: [
      { pover: 'accelerationist', stance: 'No', entry_id: 'S5' },
      { pover: 'safetyist', stance: 'Yes', entry_id: 'S2' },
    ] }],
  });

  it('shows labels to Phase 1, keeps the valid id and drops the wrong-camp one with a WARN', async () => {
    const prompts: string[] = [];
    const warn = vi.fn();
    const { data } = await runSynthesisPhases(
      { topic: 'Q?', transcript: 'unlabelled', transcriptEntries: TRANSCRIPT, camps: BUILTIN_AI_CONTEXT },
      async (p, label) => { prompts.push(p); return /Extract/.test(label) ? extract : '{}'; },
      undefined, warn, undefined, 1,
    );
    expect(prompts[0]).toContain('[S5] ');
    expect(prompts[0]).toContain('STATEMENT IDS');
    const positions = (data.areas_of_disagreement as { positions: Record<string, unknown>[] }[])[0].positions;
    expect(positions[0].entry_id).toBe('u-acc2');
    expect('entry_id' in positions[1]).toBe(false);
    expect(warn.mock.calls.some(c => /camp safetyist/.test(String(c[1])))).toBe(true);
  });

  it('without entries the prompt is unchanged and asks for nothing', async () => {
    const prompts: string[] = [];
    await runSynthesisPhases({ camps: BUILTIN_AI_CONTEXT, topic: 'Q?', transcript: 'unlabelled' }, async p => { prompts.push(p); return '{}'; }, undefined, undefined, undefined, 1);
    expect(prompts[0]).toContain('unlabelled');
    expect(prompts[0]).not.toContain('entry_id');
  });
});

describe('builder and brief', () => {
  const synthesis = {
    areas_of_disagreement: [{ id: 'd1', point: 'Pause or not', type: 'VALUES', positions: [
      { pover: 'accelerationist', stance: 'No pause.', entry_id: 'u-acc2' },
      { pover: 'safetyist', stance: 'Pause.' },
      { pover: 'skeptic', stance: 'Unclear.', entry_id: 'u-gone' },
    ] }],
  };
  const debaters = ['accelerationist', 'safetyist', 'skeptic'];

  it('sets sourceEntryId and statementLabel only for an entry in the loaded debate', () => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis, debaters, transcriptIds: TRANSCRIPT.map(e => e.id) });
    const [acc, saf, skp] = view.disputes[0].positions;
    expect(acc).toMatchObject({ sourceEntryId: 'u-acc2', statementLabel: 'S5' });
    expect(saf.sourceEntryId).toBeUndefined();
    expect(skp.sourceEntryId).toBeUndefined();
    expect(skp.statementLabel).toBeUndefined();
  });

  it('gives no link without transcriptIds', () => {
    const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis, debaters });
    expect(view.disputes[0].positions.every(p => p.sourceEntryId === undefined)).toBe(true);
  });

  it('the brief prints (statement S5) on the linked stance only', () => {
    const md = synthesisBriefLines(buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis, debaters, transcriptIds: TRANSCRIPT.map(e => e.id) })).join('\n');
    expect(synthesisBrief(synthesis, { camps: BUILTIN_AI_CONTEXT, debaters, transcriptIds: TRANSCRIPT.map(e => e.id) }).join('\n')).toBe(md);
    expect(md).toContain('No pause. (statement S5)');
    expect(md).not.toMatch(/Pause\. \(statement/);
    expect(md).not.toMatch(/Unclear\. \(statement/);
  });
});
