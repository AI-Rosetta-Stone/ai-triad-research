// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745: exports say which model wrote the synthesis, by a name a person knows.

import { describe, it, expect } from 'vitest';
import registry from '../../ai-models.json' with { type: 'json' };
import { dynamicModelId } from '../ai-client/registry.js';
import { synthesisWriterLine } from './synthesisWriterLine.js';
import { debateToText, debateToMarkdown } from './debateExport.js';
import { formatDebateMarkdown } from './formatters.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const known = registry.models[0];
const local = dynamicModelId('http://localhost:11434', 'made-up:7b');
const session = (model?: string, structured = false) => ({
  id: 'd', title: 't', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', phase: 'closed',
  topic: { original: 'x', final: 'x', refined: null }, active_povers: [], source_type: 'topic',
  transcript: [{ id: 'S1', timestamp: '2026-01-01T00:00:00Z', type: 'concluding', speaker: 'system', content: 'The plain summary.', taxonomy_refs: [],
    metadata: { ...(structured ? { synthesis: { areas_of_agreement: [{ point: 'Both agree.' }] } } : {}), ...(model ? { synthesis_model: model } : {}) } }],
});
const exporters: [string, (s: ReturnType<typeof session>) => string][] = [
  ['text', s => debateToText(s as never, { camps: BUILTIN_AI_CONTEXT } as never)],
  ['markdown', s => debateToMarkdown(s as never, { camps: BUILTIN_AI_CONTEXT } as never)],
  ['CLI markdown', s => formatDebateMarkdown(s as never, BUILTIN_AI_CONTEXT)],
];

describe('synthesisWriterLine', () => {
  it('uses the registry label, a local model\'s own name, and nothing when unrecorded', () => {
    expect(synthesisWriterLine({ metadata: { synthesis_model: known.id } })).toBe(`Synthesis written by ${known.label}.`);
    expect(synthesisWriterLine({ metadata: { synthesis_model: local } })).toBe('Synthesis written by made-up:7b.');
    expect(synthesisWriterLine({ metadata: {} })).toBeNull();
    expect(synthesisWriterLine(undefined)).toBeNull();
  });

  it.each(exporters)('the %s export carries it, with and without structured data', (_name, run) => {
    for (const structured of [false, true]) {
      const out = run(session(local, structured));
      expect(out).toContain('Synthesis written by made-up:7b.');
      expect(out).not.toContain(local);
      expect(run(session(undefined, structured))).not.toContain('Synthesis written by');
    }
  });
});
