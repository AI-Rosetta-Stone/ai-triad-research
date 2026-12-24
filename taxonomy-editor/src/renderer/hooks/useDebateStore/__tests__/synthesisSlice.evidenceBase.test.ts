// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2366 (t/2332): the renderer builds the synthesis input itself, so it must pass the evidence base (the debate's cited sources and fact-check verdicts) the way the CLI path does.
import { describe, it, expect } from 'vitest';
import { makeSession } from './storeTestHarness';
import { buildSynthesisInput } from '../slices/synthesisSlice';

const stmt = (id: string, speaker: string, doc: string, title: string) => ({ id, timestamp: 't', type: 'statement', speaker, content: 'c', taxonomy_refs: [], _doc: doc, _title: title });

describe('buildSynthesisInput passes evidenceBase (t/2366)', () => {
  it('lists the sources the statements cited (titles from the diagnostics) and the fact-check verdicts', () => {
    const transcript = [
      stmt('e1', 'accelerationist', 'doc-a-2026', 'Audit study'),
      stmt('e2', 'safetyist', 'doc-a-2026', 'Audit study'),
      { id: 'e3', timestamp: 't', type: 'fact-check', speaker: 'system', content: 'x', taxonomy_refs: [], metadata: { fact_check: { verdict: 'supported', finding: 'The audit study exists.' } } },
    ];
    const entries: Record<string, unknown> = {};
    for (const e of transcript.filter(t => t.type === 'statement')) {
      entries[e.id] = { stage_diagnostics: [{ stage: 'evidence', work_product: { evidence_utilization: { cited_docs: [{ doc_id: (e as { _doc: string })._doc, title: (e as { _title: string })._title }] } } }] };
    }
    const debate = makeSession({ transcript, diagnostics: { enabled: true, entries, overview: {} } });
    const input = buildSynthesisInput(debate as never, undefined as never, [] as never, 'model-x', (() => ({ policies: [] })) as never);
    expect(input.evidenceBase?.sources.map(s => [s.doc_id, s.title, s.camps])).toEqual([['doc-a-2026', 'Audit study', ['accelerationist', 'safetyist']]]);
    expect(input.evidenceBase?.verdicts).toEqual([{ verdict: 'supported', finding: 'The audit study exists.' }]);
  });

  it('a debate with no citations and no verdicts gets an empty evidence base, not none', () => {
    const input = buildSynthesisInput(makeSession({ transcript: [] }) as never, undefined as never, [] as never, 'model-x', (() => ({ policies: [] })) as never);
    expect(input.evidenceBase).toEqual({ sources: [], verdicts: [], total: { sources: 0, verdicts: 0 } });
  });
});
