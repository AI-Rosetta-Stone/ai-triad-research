// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33): an export given the topic's camps (DebateExportOptions.camps) writes the synthesis brief with that topic's debaters
// and labels; with none, the built-in AI camps stay.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { debateToMarkdown, debateToText, type ExportableDebateSession } from './debateExport.js';
import { createTopicContext, parseTopicManifest } from '../topic/browser.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the export takes the topic's camps (condition 1)
const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const session = (active_povers: string[]) => ({
  id: 'x', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', phase: 'complete',
  topic: { original: 'o', final: 'Do tariffs help?' }, active_povers, user_is_pover: false,
  transcript: [{ id: '2', timestamp: '2026-01-01T00:01:00Z', speaker: 'system', type: 'concluding', content: 'STORED', taxonomy_refs: [], metadata: { synthesis: { areas_of_agreement: [{ point: 'P', povers: [] }] } } }],
}) as unknown as ExportableDebateSession;

describe('debate export with the topic camps (t/2778)', () => {
  it('Markdown and text name the pack debaters by their labels', () => {
    expect(debateToMarkdown(session(['grower', 'broker']), { camps: orchard })).toContain('**Debaters:** Grower vs Broker');
    expect(debateToText(session(['grower', 'broker']), { camps: orchard })).toContain('Debaters: Grower vs Broker');
  });

  it('with no camps, a pack debater is left out and the AI debaters stay', () => {
    const md = debateToMarkdown(session(['grower', 'safetyist']), { camps: BUILTIN_AI_CONTEXT });
    expect(md).toContain('**Debaters:** Safetyist');
    expect(md).not.toContain('Grower');
  });
});
