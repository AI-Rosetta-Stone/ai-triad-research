// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33): the command line's debate Markdown takes the topic it gave the engine, so a non-AI topic's synthesis brief names
// that topic's debaters by their labels; with none, the built-in AI camps stay.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDebateMarkdown } from './formatters.js';
import type { DebateSession } from './types.js';
import { createTopicContext, parseTopicManifest } from '../topic/browser.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the formatter takes the topic's camps (condition 1)
const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const session = (active_povers: string[]) => ({
  id: 'x', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', phase: 'complete',
  topic: { original: 'o', final: 'Do tariffs help?' }, active_povers, user_is_pover: false,
  transcript: [{ id: '2', timestamp: '2026-01-01T00:01:00Z', speaker: 'system', type: 'concluding', content: 'STORED', taxonomy_refs: [], metadata: { synthesis: { areas_of_agreement: [{ point: 'P', povers: [] }] } } }],
}) as unknown as DebateSession;

describe('formatDebateMarkdown with the topic camps (t/2778)', () => {
  it('names the pack debaters by their labels', () => {
    expect(formatDebateMarkdown(session(['grower', 'critic']), orchard)).toContain('**Debaters:** Grower vs Critic');
  });

  it('with no camps, a pack debater is left out and the AI debaters stay', () => {
    const md = formatDebateMarkdown(session(['grower', 'skeptic']), BUILTIN_AI_CONTEXT);
    expect(md).toContain('**Debaters:** Skeptic');
    expect(md).not.toContain('Grower');
  });
});

// t/2820: the debater line of a statement and the opening headings take the pack's labels too.
describe('formatDebateMarkdown speech headings with a pack topic (t/2820)', () => {
  it('heads openings and statements, and the addressee, with the pack labels', () => {
    const s = session(['grower', 'broker']);
    s.transcript = [
      { id: 'o', timestamp: '2026-01-01T00:00:00Z', speaker: 'grower', type: 'opening', content: 'A', taxonomy_refs: [] },
      { id: 's', timestamp: '2026-01-01T00:00:01Z', speaker: 'broker', type: 'statement', addressing: 'grower', content: 'B', taxonomy_refs: [] },
    ] as unknown as DebateSession['transcript'];
    const md = formatDebateMarkdown(s, orchard);
    expect(md).toContain('### Grower (grower)');
    expect(md).toContain('### Broker (broker) \u2192 Grower (grower)');
  });
});
