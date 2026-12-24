// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2332 (t/2328 D): the evidence base of a debate for synthesis: what is listed, in which order, within which caps, and that the prompt
// is unchanged without it. Deterministic, no model call.
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { describe, it, expect, vi } from 'vitest';
import { buildSynthesisEvidenceBase, formatSynthesisEvidenceBlock, isEmptyEvidenceBase, SYNTHESIS_EVIDENCE_CAPS } from './synthesisEvidenceBase.js';
import { runSynthesisPhases } from './synthesisPhases.js';
import { synthExtractPrompt } from './prompts/synthesis.js';
import type { TranscriptEntry } from './types/session.js';
import type { DebateDiagnostics } from './types/diagnostics.js';

const entry = (id: string, speaker: string, type = 'statement', extra: Record<string, unknown> = {}): TranscriptEntry => ({ id, type, speaker, content: 'x', taxonomy_refs: [], timestamp: '2026-12-16T00:00:00.000Z', ...extra }) as unknown as TranscriptEntry;
const diag = (cited: Record<string, { doc_id: string; title?: string }[]>): DebateDiagnostics => ({
  enabled: true, overview: {} as never,
  entries: Object.fromEntries(Object.entries(cited).map(([id, docs]) => [id, { stage_diagnostics: [{ stage: 'evidence', work_product: { evidence_utilization: { cited_docs: docs } } }] } as never])),
});
const fc = (id: string, verdict: string, finding?: string) => entry(id, 'system', 'fact-check', { metadata: { fact_check: { verdict, ...(finding ? { finding } : {}), explanation: 'because' } } });

const ENTRIES = [entry('e1', 'accelerationist'), entry('e2', 'safetyist'), entry('e3', 'accelerationist'), entry('e4', 'skeptic')];

describe('buildSynthesisEvidenceBase: sources', () => {
  it('lists each cited document once with the camps that cited it, in first-citing order, and the year from its id', () => {
    const d = diag({ e1: [{ doc_id: 'alpha-report-2024', title: 'Alpha Report' }], e3: [{ doc_id: 'alpha-report-2024', title: 'Alpha Report' }, { doc_id: 'beta-study', title: 'Beta Study' }] });
    const b = buildSynthesisEvidenceBase(ENTRIES, d);
    expect(b.sources).toEqual([
      { doc_id: 'alpha-report-2024', title: 'Alpha Report', year: '2024', camps: ['accelerationist'], statements: 2 },
      { doc_id: 'beta-study', title: 'Beta Study', camps: ['accelerationist'], statements: 1 },
    ]);
  });
  it('a document cited twice in one statement counts once', () => {
    const b = buildSynthesisEvidenceBase(ENTRIES, diag({ e1: [{ doc_id: 'a-2024', title: 'A' }, { doc_id: 'a-2024', title: 'A' }] }));
    expect(b.sources[0].statements).toBe(1);
  });
  it('order: cited by 2+ camps first, then cited by more statements, then first-cited', () => {
    const d = diag({
      e1: [{ doc_id: 'solo-many', title: 'Solo Many' }, { doc_id: 'shared', title: 'Shared' }, { doc_id: 'solo-once', title: 'Solo Once' }],
      e2: [{ doc_id: 'shared', title: 'Shared' }],
      e3: [{ doc_id: 'solo-many', title: 'Solo Many' }],
    });
    expect(buildSynthesisEvidenceBase(ENTRIES, d).sources.map((s) => s.doc_id)).toEqual(['shared', 'solo-many', 'solo-once']);
  });
  it('is deterministic: the same entries, the same list, again', () => {
    const d = diag({ e1: [{ doc_id: 'p', title: 'P' }, { doc_id: 'q', title: 'Q' }], e2: [{ doc_id: 'q', title: 'Q' }] });
    expect(buildSynthesisEvidenceBase(ENTRIES, d)).toEqual(buildSynthesisEvidenceBase(ENTRIES, d));
  });
  it('the caps cut the list and `total` keeps the full count', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ doc_id: `doc-${i}`, title: `Doc ${i}` }));
    const b = buildSynthesisEvidenceBase(ENTRIES, diag({ e1: many }));
    expect(b.sources).toHaveLength(SYNTHESIS_EVIDENCE_CAPS.sources);
    expect(b.sources[0].doc_id).toBe('doc-0');
    expect(b.total.sources).toBe(12);
    expect(buildSynthesisEvidenceBase(ENTRIES, diag({ e1: many }), undefined, { sources: 2, verdicts: 0 }).sources).toHaveLength(2);
  });
  it('the title comes from the diagnostics, else from the title map, else the id', () => {
    const d = diag({ e1: [{ doc_id: 'one' }, { doc_id: 'two', title: 'Two Title' }, { doc_id: 'three' }] });
    const b = buildSynthesisEvidenceBase(ENTRIES, d, { one: { title: 'One From Map' }, three: 'x' });
    expect(b.sources.map((s) => s.title)).toEqual(['One From Map', 'Two Title', 'x']);
    expect(buildSynthesisEvidenceBase(ENTRIES, diag({ e1: [{ doc_id: 'bare-id' }] })).sources[0].title).toBe('bare-id');
  });
  it('only statements by a camp count: a system or moderator entry, or one with no diagnostics, adds nothing', () => {
    const e = [entry('m1', 'moderator'), entry('s1', 'system'), entry('e9', 'safetyist')];
    expect(buildSynthesisEvidenceBase(e, diag({ m1: [{ doc_id: 'm' }], s1: [{ doc_id: 's' }] })).sources).toEqual([]);
    expect(buildSynthesisEvidenceBase(e, undefined).sources).toEqual([]);
  });
});

describe('buildSynthesisEvidenceBase: verdicts', () => {
  it('lists the fact-check entries in stored order within the cap, the explanation standing in for a missing finding', () => {
    const e = [fc('f1', 'disputed'), fc('f2', 'accurate', 'Accurate: the figure matches.'), fc('f3', 'unsupported', 'Unsupported: no source.')];
    const b = buildSynthesisEvidenceBase(e);
    expect(b.verdicts.map((v) => v.verdict)).toEqual(['disputed', 'accurate', 'unsupported']);
    expect(b.verdicts[0].finding).toBe('because'); // no finding: the explanation
    expect(buildSynthesisEvidenceBase(e, undefined, undefined, { sources: 8, verdicts: 1 }).verdicts).toHaveLength(1);
    expect(b.total.verdicts).toBe(3);
  });
  it('ignores a fact-check without a verdict and any other entry type', () => {
    const e = [entry('f9', 'system', 'fact-check', { metadata: {} }), entry('x', 'system', 'fact-check', { metadata: { fact_check: { verdict: '' } } }), entry('s', 'accelerationist')];
    expect(buildSynthesisEvidenceBase(e).verdicts).toEqual([]);
  });
});

describe('formatSynthesisEvidenceBlock', () => {
  it('is empty when there is nothing to list', () => {
    expect(formatSynthesisEvidenceBlock(undefined)).toBe('');
    expect(formatSynthesisEvidenceBlock(buildSynthesisEvidenceBase(ENTRIES))).toBe('');
    expect(isEmptyEvidenceBase(undefined)).toBe(true);
  });
  it('lists sources and verdicts, says cited-by is not endorsement, and forbids naming an unlisted one', () => {
    const d = diag({ e1: [{ doc_id: 'alpha-2024', title: 'Alpha Report' }], e2: [{ doc_id: 'alpha-2024', title: 'Alpha Report' }] });
    const block = formatSynthesisEvidenceBlock(buildSynthesisEvidenceBase([...ENTRIES, fc('f1', 'disputed', 'Disputed: sources conflict.')], d));
    expect(block).toContain('=== EVIDENCE CITED IN THE DEBATE ===');
    expect(block).toContain('"Alpha Report" (2024): cited by accelerationist, safetyist (cited by more than one camp)');
    expect(block).toContain('- disputed: Disputed: sources conflict.');
    expect(block).toContain('does not mean that camp endorses it');
    expect(block).toContain('Name NO source or verdict that is not listed here');
  });
});

describe('the Phase 1 prompt', () => {
  const block = formatSynthesisEvidenceBlock(buildSynthesisEvidenceBase(ENTRIES, diag({ e1: [{ doc_id: 'alpha-2024', title: 'Alpha Report' }] })));
  it('is byte for byte unchanged without a block (absent or empty)', () => {
    const plain = synthExtractPrompt(BUILTIN_AI_CONTEXT, 'T', 'TR', 'policymakers');
    expect(synthExtractPrompt(BUILTIN_AI_CONTEXT, 'T', 'TR', 'policymakers', undefined, undefined, undefined)).toBe(plain);
    expect(synthExtractPrompt(BUILTIN_AI_CONTEXT, 'T', 'TR', 'policymakers', undefined, undefined, '')).toBe(plain);
    expect(plain).not.toContain('EVIDENCE CITED');
  });
  it('carries the block between the transcript and the concession rule', () => {
    const p = synthExtractPrompt(BUILTIN_AI_CONTEXT, 'T', 'TR', 'policymakers', undefined, undefined, block);
    expect(p.indexOf('TR')).toBeLessThan(p.indexOf('=== EVIDENCE CITED IN THE DEBATE ==='));
    expect(p.indexOf('=== EVIDENCE CITED IN THE DEBATE ===')).toBeLessThan(p.indexOf('CRITICAL — CONCESSION AWARENESS'));
  });
  it('runSynthesisPhases hands the block to Phase 1 only', async () => {
    const generate = vi.fn().mockResolvedValue(JSON.stringify({ areas_of_agreement: [], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] }));
    await runSynthesisPhases({ camps: BUILTIN_AI_CONTEXT, topic: 'T', transcript: 'TR', evidenceBase: buildSynthesisEvidenceBase(ENTRIES, diag({ e1: [{ doc_id: 'alpha-2024', title: 'Alpha Report' }] })) }, generate);
    const prompts = generate.mock.calls.map((c) => String(c[0]));
    expect(prompts[0]).toContain('"Alpha Report"');
    expect(prompts.slice(1).some((p) => p.includes('EVIDENCE CITED IN THE DEBATE'))).toBe(false);
  });
});
