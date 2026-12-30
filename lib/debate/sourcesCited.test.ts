// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3773: exports list the sources the debate cites, and each fact check's links. Nothing is invented.

import { describe, it, expect } from 'vitest';
import { citedSourceLines, citedSourcesOfDebate } from './sourcesCited.js';
import { debateToHtml, debateToMarkdown, debateToText, type ExportableDebateSession } from './debateExport.js';
import { factCheckExportLines, factCheckExportView } from './factCheckExport.js';
import { formatDebateMarkdown } from './formatters.js';
import type { DebateSession } from './types.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const evidence = (facts: string[], titles: string[]) => [{
  stage: 'evidence',
  raw_response: titles.map(t => `      — "${t}" (2025)`).join('\n'),
  work_product: { facts: facts.map(doc_id => ({ doc_id })), keyPoints: [] },
}];

function session(): ExportableDebateSession {
  return {
    id: 'd1', title: 'T', created_at: '2026-01-02T03:04:05Z', updated_at: '2026-01-02T03:04:05Z', phase: 'closed',
    topic: { original: 'Q?' }, active_povers: ['safetyist'], user_is_pover: false,
    transcript: [
      { id: 'e1', timestamp: '2026-01-02T03:04:05Z', type: 'statement', speaker: 'safetyist', content: 'As Frontier Model Audits shows, checks work.', taxonomy_refs: [] },
      { id: 'e2', timestamp: '2026-01-02T03:05:05Z', type: 'statement', speaker: 'safetyist', content: 'Frontier Model Audits again.', taxonomy_refs: [] },
    ],
    doc_meta: { 'audits-2025': { title: 'Frontier Model Audits', resolved_url: 'https://example.org/a', authors: ['A. One', 'B. Two'], date_published: '2025-03-01' } },
    diagnostics: { entries: {
      e1: { stage_diagnostics: evidence(['audits-2025', 'unread-2024'], ['Frontier Model Audits', 'Unread Paper On Things']) },
      e2: { stage_diagnostics: evidence(['audits-2025'], ['Frontier Model Audits']) },
    } },
  };
}

describe('the sources a debate cites (t/3773)', () => {
  it('lists each cited source once with its stored facts, and no source that was only offered', () => {
    expect(citedSourcesOfDebate(session())).toEqual([{ docId: 'audits-2025', title: 'Frontier Model Audits', authors: ['A. One', 'B. Two'], date: '2025-03-01', url: 'https://example.org/a' }]);
    expect(citedSourceLines(session())).toEqual(['- Frontier Model Audits | A. One, B. Two | 2025-03-01 | https://example.org/a']);
  });

  it('gives no link, author or date the debate does not store', () => {
    const bare = session();
    delete bare.doc_meta;
    expect(citedSourceLines(bare)).toEqual(['- Frontier Model Audits | 2025']);
  });

  it('takes the links a statement writes when the debate has no evidence record', () => {
    const linked = session();
    delete linked.diagnostics;
    linked.transcript[0].content = 'See [a report](https://example.org/r).';
    expect(citedSourceLines(linked)).toEqual(['- a report | https://example.org/r']);
  });

  it('puts the list in the Markdown and text exports, and nothing when none is cited', () => {
    const md = debateToMarkdown(session(), { camps: BUILTIN_AI_CONTEXT });
    expect(md).toContain('## Sources cited\n\n- Frontier Model Audits | A. One, B. Two | 2025-03-01 | https://example.org/a');
    expect(debateToText(session(), { camps: BUILTIN_AI_CONTEXT })).toContain('SOURCES CITED');
    const none = session();
    none.transcript.forEach(e => { e.content = 'No source here.'; });
    expect(debateToMarkdown(none, { camps: BUILTIN_AI_CONTEXT })).not.toContain('Sources cited');
  });
});

describe('a fact check’s links (t/3773)', () => {
  const entry = { content: 'x', metadata: { fact_check: { verdict: 'supported', finding: 'It is so.', web_search_citations: [
    { title: 'Report', uri: 'https://example.org/1' }, { title: 'Report', uri: 'https://example.org/1' }, { title: 'No link', uri: '' },
  ] } } };

  it('lists each source once, with its link when one is saved', () => {
    expect(factCheckExportView(entry).sourceLinks).toEqual([{ title: 'Report', url: 'https://example.org/1' }, { title: 'No link', url: null }]);
    expect(factCheckExportLines(entry, 'markdown').join('\n')).toContain('Sources:\n- Report | https://example.org/1\n- No link');
  });
});

describe('the notice that the debaters are AI (t/3784)', () => {
  it('sits under the title of the text, Markdown and HTML exports', () => {
    const line = 'The debaters are AI. This is not advice or reporting.';
    expect(debateToText(session(), { camps: BUILTIN_AI_CONTEXT }).split('\n').slice(0, 6)).toContain(line);
    expect(debateToMarkdown(session(), { camps: BUILTIN_AI_CONTEXT }).split('\n').slice(0, 3)).toContain(line);
    expect(debateToHtml(session(), { camps: BUILTIN_AI_CONTEXT })).toContain(`</h1>\n<p>${line}</p>`);
  });
});

describe('the command-line Markdown (t/3773, t/3784)', () => {
  it('says the debaters are AI under the title, and lists the cited sources', () => {
    const out = formatDebateMarkdown(session() as unknown as DebateSession, BUILTIN_AI_CONTEXT);
    expect(out.startsWith('# Debate: T\n\nThe debaters are AI. This is not advice or reporting.\n')).toBe(true);
    expect(out.split('The debaters are AI')).toHaveLength(2);
    expect(out).toContain('## Sources cited\n\n- Frontier Model Audits | A. One, B. Two | 2025-03-01 | https://example.org/a');
  });
});
