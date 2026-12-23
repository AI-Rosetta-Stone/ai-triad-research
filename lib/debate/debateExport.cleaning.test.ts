// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1926: the text, Markdown and HTML file exports read the older flat session.synthesis directly and used to carry claim ids and pipeline
// meta-text that the card no longer shows (t/1895, t/1923). They now print a cleaned copy; the stored synthesis is never changed.
import { describe, it, expect, vi } from 'vitest';
import { debateToText, debateToMarkdown, debateToHtml, type ExportableDebateSession } from './debateExport.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the export takes the topic's camps (condition 1)
const LEAK = 'Should the trigger be compute or capability? C9 attacks C3. The disagreement list was empty, so this entry comes from the argument map.';
const IDS = /\bC\d/;
const META = /disagreement list|argument map|this entry comes/i;

const session = (): ExportableDebateSession => ({
  id: 'd1', title: 'T', created_at: 't', updated_at: 't', phase: 'closed',
  topic: { original: 'Q?', final: 'Q?' }, active_povers: ['accelerationist', 'safetyist', 'skeptic'], user_is_pover: false,
  transcript: [],
  synthesis: {
    summary: 'C9 is stronger than C3. This summary comes from the argument map.',
    areas_of_agreement: ['Both camps accept that C9 holds.', { point: 'Disclosure helps. C3 supports it.' }],
    areas_of_disagreement: [LEAK, { point: LEAK }],
    unresolved_questions: ['Does C9 survive C3?'],
  },
});

describe.each([
  ['debateToText', debateToText],
  ['debateToMarkdown', debateToMarkdown],
  ['debateToHtml', debateToHtml],
])('%s prints cleaned synthesis text (t/1926)', (_name, exporter) => {
  it('has no claim id and no pipeline meta-text in the summary, the lists or the questions', () => {
    const out = exporter(session(), { camps: BUILTIN_AI_CONTEXT });
    expect(out).not.toMatch(IDS);
    expect(out).not.toMatch(META);
    expect(out).toContain('Should the trigger be compute or capability?');
    expect(out).toContain('Does that claim survive that claim?');
  });
  it('leaves the stored session untouched', () => {
    const s = session();
    const before = JSON.stringify(s);
    exporter(s, { camps: BUILTIN_AI_CONTEXT });
    expect(JSON.stringify(s)).toBe(before);
  });
  it('clean text exports unchanged and logs nothing', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      const s = session();
      s.synthesis = { summary: 'A plain summary.', areas_of_agreement: ['One point.'], areas_of_disagreement: [], unresolved_questions: ['Is it so?'] };
      const out = exporter(s, { camps: BUILTIN_AI_CONTEXT });
      expect(out).toContain('A plain summary.');
      expect(out).toContain('Is it so?');
      expect(record).not.toHaveBeenCalled();
    } finally { clearGlobalRecorder(); }
  });
});

describe('the export WARN', () => {
  it('records one WARN per export when it cleaned something', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      debateToText(session(), { camps: BUILTIN_AI_CONTEXT });
      const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0].message).toMatch(/Synthesis export: cleaned/);
    } finally { clearGlobalRecorder(); }
  });
});

// t/2083: the exports list disputes as bare lines (no D1/D2 rows), so a disagreement id must not become a "dispute D{n}" label there.
describe.each([
  ['debateToText', debateToText],
  ['debateToMarkdown', debateToMarkdown],
  ['debateToHtml', debateToHtml],
])('%s: a disagreement id reads "that dispute", never a D{n} label (t/2083)', (_name, exporter) => {
  const withDisputes = (): ExportableDebateSession => {
    const s = session();
    s.synthesis = {
      summary: 'See D1 for the main split.',
      areas_of_disagreement: [{ id: 'd1', point: 'The first split (D2) is about cost.' }, { id: 'd2', point: 'The second split is about speed.' }],
      unresolved_questions: ['Does D1 hold?'],
    };
    return s;
  };
  it('an id that maps to a disagreement row and one that does not both read "that dispute"', () => {
    const out = exporter(withDisputes(), { camps: BUILTIN_AI_CONTEXT });
    expect(out).not.toMatch(/dispute D\d|\(D\d\)|See D\d|Does D\d/i);
    expect(out).toContain('See that dispute for the main split.');
    expect(out).toContain('The first split (that dispute) is about cost.');
    expect(out).toContain('Does that dispute hold?');
  });
});
