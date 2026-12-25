// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { recordFigureCheck } from './figureRecord.js';
import type { DebateEngineInternals } from '../internals.js';

function makeEngine(over: { transcript?: object[]; entries?: Record<string, object>; document_analysis?: object } = {}) {
  const entries: Record<string, Record<string, unknown>> = { ...(over.entries as Record<string, Record<string, unknown>>) };
  const engine = {
    config: {},
    session: { id: 'd1', topic: { original: 'Should the city charge for driving?', final: 'Should the city charge for driving?' }, transcript: over.transcript ?? [], document_analysis: over.document_analysis, diagnostics: { entries } },
    recordDiagnostic: (id: string, data: object) => { entries[id] = { ...entries[id], ...data }; },
  } as unknown as DebateEngineInternals;
  const flagged = (id: string, statement: string): string[] => {
    recordFigureCheck(engine, id, statement);
    return (entries[id].unsupported_figures as { text: string }[]).map(f => f.text);
  };
  return { flagged, entries };
}

const evidence = (raw_response: string) => ({ stage_diagnostics: [{ stage: 'evidence', raw_response }] });

describe('recordFigureCheck (t/3394)', () => {
  it('lists an invented figure again when the other side repeats it', () => {
    const { flagged } = makeEngine({ transcript: [{ speaker: 'for', content: 'The bakery absorbs twenty percent higher fees.' }] });
    expect(flagged('e1', 'The bakery absorbs twenty percent higher fees.')).toEqual(['twenty percent']);
    expect(flagged('e2', 'You say fees rose 20 percent.')).toEqual(['20 percent']);
  });

  it('takes the evidence of an earlier turn as given', () => {
    const { flagged } = makeEngine({ entries: { e1: evidence('Bus speeds rose 6 percent.') } });
    expect(flagged('e2', 'Speeds rose by six percent.')).toEqual([]);
  });

  it('takes what the person wrote, the document and the ideas block as given', () => {
    const { flagged } = makeEngine({ transcript: [{ speaker: 'user', content: 'The toll is $9.' }], document_analysis: { claims: ['It raises $500 million.'], count: 77 }, entries: { e1: { taxonomy_context: 'Ridership fell 30 percent.' } } });
    expect(flagged('e1', 'A $9 toll raises $500 million, though ridership fell 30 percent and 77 lines closed.')).toEqual(['77']);
  });

  it('takes no figure from the instructions or style examples in the request sent to the model', () => {
    const example = 'Make it visceral: a worker labeling content for $2 an hour.';
    const { flagged } = makeEngine({ entries: { e1: { prompt: example, stage_diagnostics: [{ stage: 'brief', prompt: example }, { stage: 'draft', prompt: example, raw_response: example }] } } });
    expect(flagged('e1', 'Someone is labeling content for $2 an hour.')).toEqual(['$2']);
  });

  it('records how many figures the turn states', () => {
    const { flagged, entries } = makeEngine();
    flagged('e1', 'Nothing to count here.');
    expect(entries.e1.figures_found).toBe(0);
  });
});
