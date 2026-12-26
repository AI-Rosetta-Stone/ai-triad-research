// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3454: exports mark the taxonomy refs whose node has no source (docs/ux/new-topic-flow.md 8.1).

import { describe, it, expect } from 'vitest';
import { debateToHtml, debateToMarkdown, debateToText, type DebateExportOptions, type ExportableDebateSession } from './debateExport.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const ref = (node_id: string) => ({ node_id, relevance: 'why' });
const session: ExportableDebateSession = {
  id: 'd1', title: 'T', created_at: '2026-12-25T00:00:00Z', updated_at: '2026-12-25T00:00:00Z', phase: 'debate',
  topic: { original: 'Q' }, active_povers: ['safetyist'], user_is_pover: false,
  transcript: [{ id: 'e1', timestamp: '2026-12-25T00:00:00Z', type: 'statement', speaker: 'safetyist', content: 'Words.', taxonomy_refs: [ref('n-none'), ref('n-cited'), ref('n-ok')] }],
};
const marked: DebateExportOptions = { camps: BUILTIN_AI_CONTEXT, sourceMarks: { noSourceNodeIds: ['n-none'], citedDocumentCounts: { 'n-cited': 2 } } };

describe('source marks in debate exports', () => {
  it('Markdown marks both levels and leaves an evidenced node alone', () => {
    expect(debateToMarkdown(session, marked)).toContain('\`n-none\` (No source): why | \`n-cited\` (Cited, not yet evidenced): why | \`n-ok\`: why');
  });

  it('text marks both levels, with or without the reasoning', () => {
    const out = debateToText(session, { ...marked, includeReasoning: false });
    expect(out).toContain('[n-none] (No source)\n    [n-cited] (Cited, not yet evidenced)\n    [n-ok]\n');
  });

  it('the PDF page carries them too', () => {
    expect(debateToHtml(session, marked)).toContain('<code>n-none</code> (No source)');
  });

  it('an answer with no cited list marks only nodes with no source', () => {
    const out = debateToText(session, { camps: BUILTIN_AI_CONTEXT, sourceMarks: { noSourceNodeIds: ['n-none'] } });
    expect(out).toContain('[n-cited] — why');
    expect(out).toContain('[n-none] (No source) — why');
  });

  it('without marks the refs print as before', () => {
    expect(debateToText(session, { camps: BUILTIN_AI_CONTEXT })).toContain('[n-none] — why\n    [n-cited] — why');
  });
});
