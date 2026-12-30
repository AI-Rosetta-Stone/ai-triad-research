// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/771: exports show a fact check's verdict, read from metadata, exactly once for every entry shape.

import { describe, it, expect } from 'vitest';
import { factCheckExportView, factCheckExportLines, factCheckSummaryText, FACT_VERDICT_LABEL, NO_SEARCH_NOTE, NO_SOURCES_NOTE } from './factCheckExport.js';
import { debateToText, debateToMarkdown, debateToHtml, type ExportableDebateSession } from './debateExport.js';
import { formatDebateMarkdown } from './formatters.js';
import type { DebateSession } from './types.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the export takes the topic's camps (condition 1)
// A new app entry (after t/766): content is the claim and explanation only.
const newEntry = {
  id: 'f1', timestamp: 't', type: 'fact-check', speaker: 'system', taxonomy_refs: [],
  content: '*"Women hold 45% of C-suite roles."*\n\nThe evidence shows 29%.',
  metadata: { fact_check: {
    verdict: 'partially_accurate', checked_text: 'Women hold 45% of C-suite roles.',
    finding: 'Overstated. Women hold 29% of C-suite positions as of 2024, not 45%.',
    finding_points: ['A 2024 industry survey reports 29%.'], limit: 'One survey year.',
    explanation: 'The evidence shows 29%.',
    web_search_citations: [{ title: 'Women in the Workplace 2024', uri: 'https://example.org/a' }, { title: 'Women in the Workplace 2024', uri: 'https://example.org/b' }],
  } },
};
// A new app entry without a finding (e.g. the validator dropped it).
const noFinding = { ...newEntry, id: 'f2', metadata: { fact_check: { verdict: 'disputed', checked_text: 'X is Y.', explanation: 'Sources conflict on X.' } } };
// An old app entry (before t/766): the title line carries the verdict.
const oldEntry = { ...newEntry, id: 'f3', content: '**Fact Check: Supported**\n\n*"X is Y."*\n\nConfirmed by the report.', metadata: { fact_check: { verdict: 'supported', explanation: 'Confirmed by the report.' } } };
// An engine (CLI) entry: metadata.verdict, content states it.
const engineEntry = { ...newEntry, id: 'f4', content: 'Claim AN-3 — false: The report says the opposite.', metadata: { source: 'auto', verdict: 'false', claim_text: 'X rose.', web_search_used: true } };

const count = (hay: string, needle: string) => hay.split(needle).length - 1;

const autoCheck = (more: Record<string, unknown>) => ({ ...engineEntry, id: 'f5', metadata: { ...engineEntry.metadata, ...more } });

describe('an automatic check with no web search (t/3414)', () => {
  const unsearched = autoCheck({ web_search_used: false });

  it('says so in the text and Markdown exports and marks the summary line', () => {
    expect(factCheckExportLines(unsearched, 'text')).toEqual([unsearched.content, '', NO_SEARCH_NOTE]);
    expect(debateToText(exportable([unsearched]), { camps: BUILTIN_AI_CONTEXT })).toContain(NO_SEARCH_NOTE);
    expect(debateToMarkdown(exportable([unsearched]), { camps: BUILTIN_AI_CONTEXT })).toContain(NO_SEARCH_NOTE);
    expect(formatDebateMarkdown(session([unsearched]), BUILTIN_AI_CONTEXT)).toContain('- **False** _[auto]_ _(no web search)_: Claim AN-3');
  });

  it('says nothing for a searched check, a pending one, one from our documents or one with saved sources', () => {
    for (const entry of [
      autoCheck({ web_search_used: true }),
      autoCheck({ web_search_used: false, verdict: 'pending' }),
      autoCheck({ source: 'evidence_qbaf' }),
      newEntry,
    ]) {
      expect(factCheckExportLines(entry, 'text').join('\n')).not.toContain(NO_SEARCH_NOTE);
      expect(factCheckExportLines(entry, 'text').join('\n')).not.toContain(NO_SOURCES_NOTE);
    }
  });
});

describe('a check a person asked for with no saved web sources (t/3411#9)', () => {
  // The app sets web_search_used whenever the search call returned text, so queries without sources, or the flag, change nothing.
  const flagged = { ...noFinding, metadata: { fact_check: { ...noFinding.metadata.fact_check, web_search_used: true, web_search_queries: ['q'] } } };

  it('says so in the exports and tags the summary line', () => {
    for (const entry of [noFinding, flagged]) {
      expect(factCheckExportLines(entry, 'text').slice(-2)).toEqual(['', NO_SOURCES_NOTE]);
      expect(debateToText(exportable([entry]), { camps: BUILTIN_AI_CONTEXT })).toContain(NO_SOURCES_NOTE);
      expect(formatDebateMarkdown(session([entry]), BUILTIN_AI_CONTEXT)).toContain('- **Disputed** _[user]_ _(no web sources)_: ');
    }
  });

  it('a citation with no title is still a saved source', () => {
    const untitled = { ...noFinding, metadata: { fact_check: { ...noFinding.metadata.fact_check, web_search_citations: [{ uri: 'u' }] } } };
    expect(factCheckExportLines(untitled, 'text')).not.toContain(NO_SOURCES_NOTE);
  });
});

describe('factCheckExportView', () => {
  it('reads the verdict from metadata.fact_check, else metadata.verdict, with the shared labels', () => {
    expect(factCheckExportView(newEntry).label).toBe('Partly accurate');
    expect(factCheckExportView(engineEntry).label).toBe('False');
    expect(factCheckExportView({ content: 'x', metadata: { fact_check: { verdict: 'verified' } } }).label).toBe('Supported');
    expect(factCheckExportView({ content: 'x' }).label).toBe('Unknown');
  });

  it('labels match the card pill text when upper-cased', () => {
    expect(Object.values(FACT_VERDICT_LABEL).map(l => l.toUpperCase())).toEqual(['SUPPORTED', 'PARTLY ACCURATE', 'DISPUTED', 'FALSE', "CAN'T VERIFY"]);
  });

  it('dedupes citation titles; the titles list holds no urls', () => {
    expect(factCheckExportView(newEntry).sources).toEqual(['Women in the Workplace 2024']);
  });
});

describe('factCheckExportLines', () => {
  it('new entry: verdict, checked claim, finding, points, limit, sources', () => {
    const out = factCheckExportLines(newEntry, 'text').join('\n');
    expect(out).toBe([
      'Fact check: Partly accurate',
      'Checked: "Women hold 45% of C-suite roles."',
      '',
      'Overstated. Women hold 29% of C-suite positions as of 2024, not 45%.',
      '- A 2024 industry survey reports 29%.',
      'Limit: One survey year.',
      '',
      'Sources:',
      ...factCheckExportView(newEntry).sourceLinks.map(l => `- ${l.title} | ${l.url}`), // t/3773: each saved link
    ].join('\n'));
    expect(factCheckExportLines(newEntry, 'markdown')[0]).toBe('**Fact check: Partly accurate**');
  });

  it('no finding: falls back to the explanation', () => {
    expect(factCheckExportLines(noFinding, 'text')).toEqual(['Fact check: Disputed', 'Checked: "X is Y."', '', 'Sources conflict on X.', '', NO_SOURCES_NOTE]);
  });

  it('old app entry and engine entry: content as stored, so the verdict appears once', () => {
    expect(factCheckExportLines(oldEntry, 'markdown')).toEqual([oldEntry.content, '', NO_SOURCES_NOTE]);
    expect(factCheckExportLines(engineEntry, 'text')).toEqual([engineEntry.content]);
  });

  it('legacy app entry with no stored verdict: label from the title line, title stripped, verdict once (Quality, #5600)', () => {
    const legacy = { content: '**Fact Check: Disputed**\n\n*"X is Y."*\n\nSources conflict.', metadata: {} };
    const s = factCheckSummaryText(legacy);
    expect(s.label).toBe('Disputed');
    expect(s.text).toBe('*"X is Y."*\n\nSources conflict.');
    expect(count(`${s.label}: ${s.text}`, 'Disputed')).toBe(1);
  });

  it('caps the summary body at 240 characters by default', () => {
    const long = { content: 'x', metadata: { fact_check: { verdict: 'supported', explanation: 'y'.repeat(300) } } };
    expect(factCheckSummaryText(long).text).toHaveLength(240);
    expect(factCheckSummaryText(long, 50).text).toHaveLength(50);
  });

  it("falls back to the engine entry's claim_text for Checked", () => {
    expect(factCheckExportView(engineEntry).checked).toBe('X rose.');
  });

  it('summary text never repeats the verdict', () => {
    expect(factCheckSummaryText(oldEntry)).toEqual({ label: 'Supported', text: 'Confirmed by the report.' });
    expect(factCheckSummaryText(engineEntry)).toEqual({ label: 'False', text: 'Claim AN-3: The report says the opposite.' });
  });
});

const exportable = (entries: unknown[]): ExportableDebateSession => ({
  id: 'd1', title: 'T', created_at: 't', updated_at: 't', phase: 'closed', topic: { original: 'Q?', final: 'Q?' },
  active_povers: ['accelerationist', 'safetyist', 'skeptic'], user_is_pover: false, transcript: entries as ExportableDebateSession['transcript'],
});
const session = (entries: unknown[]) => ({
  id: 'd1', title: 'T', created_at: 't', updated_at: 't', phase: 'closed', topic: { original: 'Q?', refined: null, final: 'Q?' },
  source_type: 'topic', source_ref: '', source_content: '', active_povers: ['accelerationist', 'safetyist', 'skeptic'],
  user_is_pover: false, context_summaries: [], transcript: entries,
}) as unknown as DebateSession;

describe('exports carry the verdict once (t/771 regression)', () => {
  it('debateToText and debateToMarkdown: a new entry has its verdict', () => {
    expect(debateToText(exportable([newEntry]), { camps: BUILTIN_AI_CONTEXT })).toContain('Fact check: Partly accurate');
    expect(debateToMarkdown(exportable([newEntry]), { camps: BUILTIN_AI_CONTEXT })).toContain('**Fact check: Partly accurate**');
  });

  it('debateToHtml (what the PDF export prints) has the verdict', () => {
    expect(debateToHtml(exportable([newEntry]), { camps: BUILTIN_AI_CONTEXT })).toMatch(/<strong>Fact check: Partly accurate<\/strong>/);
  });

  it('debateToText and debateToMarkdown: an old entry and an engine entry have it exactly once', () => {
    const text = debateToText(exportable([oldEntry, engineEntry]), { camps: BUILTIN_AI_CONTEXT });
    const md = debateToMarkdown(exportable([oldEntry, engineEntry]), { camps: BUILTIN_AI_CONTEXT });
    for (const out of [text, md]) {
      expect(count(out.toLowerCase(), 'fact check: supported')).toBe(1);
      expect(count(out, 'false')).toBe(1);
    }
  });

  it('formatDebateMarkdown: labels from metadata, once each', () => {
    const out = formatDebateMarkdown(session([newEntry, oldEntry, engineEntry]), BUILTIN_AI_CONTEXT);
    expect(out).toContain('- **Partly accurate** _[user]_: Overstated. Women hold 29%');
    expect(out).toContain('- **Supported** _[user]_ _(no web sources)_: Confirmed by the report.');
    expect(out).toContain('- **False** _[auto]_: Claim AN-3: The report says the opposite.');
    expect(out).toContain('*3 checks: 1 Partly accurate, 1 Supported, 1 False*');
    expect(out).not.toContain('unknown');
  });
});

describe('an unsearched check that kept the model answer apart (t/3397)', () => {
  const entry = {
    type: 'fact-check',
    content: 'Claim AN-3 — unverifiable: no web search ran.',
    metadata: { source: 'auto', verdict: 'unverifiable', claim_text: 'The toll is $15.', model_answer: 'It is $15.', web_search_used: false },
  };

  it('says once that no search ran, and never prints the model answer', () => {
    const out = factCheckExportLines(entry, 'markdown').join('\n');
    expect(out).toContain('no web search ran');
    expect(out).not.toContain(NO_SEARCH_NOTE);
    expect(out).not.toContain('It is $15.');
  });
});
