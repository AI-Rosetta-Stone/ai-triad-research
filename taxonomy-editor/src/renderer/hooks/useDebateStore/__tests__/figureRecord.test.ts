// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3398: a turn recorded by the app lists the figures nothing it was given states.
import { describe, it, expect } from 'vitest';
import { recordDiagnostic } from '../shared/diagnostics';
import type { DebateSession } from '../../../types/debate';

function record(speaker: string, type: string, statement: string): { figures_found?: number; unsupported_figures?: { text: string }[] } {
  let debate = {
    id: 'd', topic: { original: 'A $5 billion toll', final: 'A $5 billion toll' }, source_content: '',
    transcript: [{ id: 'e1', type, speaker, content: statement }],
  } as unknown as DebateSession;
  recordDiagnostic(() => ({ activeDebate: debate }), (partial: { activeDebate: DebateSession }) => { debate = partial.activeDebate; }, 'e1', { raw_response: statement, taxonomy_context: 'ideas' });
  return debate.diagnostics!.entries.e1;
}

describe('figure check on an app turn (t/3398)', () => {
  it('lists only the figure the turn was not given', () => {
    const entry = record('skeptic', 'statement', 'The $5 billion toll cut traffic by 37%.');
    expect(entry.figures_found).toBe(2);
    expect(entry.unsupported_figures?.map((f) => f.text)).toEqual([expect.stringContaining('37')]);
  });

  it('drops the first version\'s figures when the lookahead step rewrites the turn', () => {
    let debate = {
      id: 'd', topic: { original: 'A toll', final: 'A toll' }, source_content: '',
      transcript: [{ id: 'e1', type: 'statement', speaker: 'skeptic', content: 'It cut traffic by 37%.' }],
    } as unknown as DebateSession;
    const get = () => ({ activeDebate: debate });
    const set = (partial: { activeDebate: DebateSession }) => { debate = partial.activeDebate; };
    recordDiagnostic(get, set, 'e1', { raw_response: 'It cut traffic by 37%.' });
    expect(debate.diagnostics!.entries.e1.figures_found).toBe(1);
    debate = { ...debate, transcript: [{ ...debate.transcript[0], content: 'It cut traffic by 52%.', metadata: { lookahead_regenerated: true } }] };
    recordDiagnostic(get, set, 'e1', { lookahead: { stage: 'lookahead' } as never });
    expect(debate.diagnostics!.entries.e1).not.toHaveProperty('figures_found');
    expect(debate.diagnostics!.entries.e1).not.toHaveProperty('unsupported_figures');
  });

  it('records nothing on what a person typed', () => {
    expect(record('user', 'statement', 'Traffic fell 37%.').figures_found).toBeUndefined();
  });
});
