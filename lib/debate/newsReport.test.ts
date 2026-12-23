// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 6: characterization pins for the news report's inputs, written on the ORIGINAL code (the three AI camp names built in).
// After: the same pins on BUILTIN_AI_CONTEXT, and a three-camp non-AI pack (pack-b, orchard-trade: grower, broker, critic).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';
import { extractTranscriptHighlights, summarizeArgumentNetwork } from './newsReport.js';
import type { ArgumentNetworkEdge, ArgumentNetworkNode, TranscriptEntry } from './types.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const entry = (speaker: string, type: string, content: string, moves?: string[]) => ({
  id: content, speaker, type, content, timestamp: '', taxonomy_refs: [], ...(moves ? { metadata: { move_types: moves.map(move => ({ move })) } } : {}),
}) as unknown as TranscriptEntry;
const claim = (id: string, speaker: string, computed_strength: number) => ({ id, speaker, computed_strength, text: `Claim ${id}` }) as unknown as ArgumentNetworkNode;

const highlights = (t: TranscriptEntry[], n?: ArgumentNetworkNode[], camps: CampSlice = BUILTIN_AI_CONTEXT) => extractTranscriptHighlights(t, n, camps);
const summary = (n: ArgumentNetworkNode[], e: ArgumentNetworkEdge[], camps: CampSlice = BUILTIN_AI_CONTEXT) => summarizeArgumentNetwork(n, e, camps);

/** Two rounds of the three seats, with a moderator, a reader and a seat of no camp between them. */
const debate = (a: string, b: string, c: string) => [
  entry('moderator', 'statement', 'mod 1'), entry(a, 'opening', 'a opens'), entry(b, 'opening', 'b opens'), entry('user', 'statement', 'reader asks'), entry('stranger', 'opening', 'x opens'), entry(c, 'opening', 'c opens'),
  entry(a, 'statement', 'a pivots', ['PIVOT']), entry('moderator', 'statement', 'mod 2', ['CONCEDE']), entry(b, 'statement', 'b holds', ['ASSERT']), entry(c, 'concluding', 'c closes'),
];
const claims = (a: string, b: string, c: string) => [claim('1', a, 0.4), claim('2', a, 0.9), claim('3', b, 0.7), claim('4', c, 0.2), claim('5', 'system', 1), claim('6', 'stranger', 1)];
const expected = (a: string, b: string, c: string) => [
  '=== OPENING POSITIONS ===', `${a}: a opens`, `${b}: b opens`, `${c}: c opens`,
  '\n=== STRONGEST ARGUMENTS ===', `${a} (strength 0.90): "Claim 2"`, `${b} (strength 0.70): "Claim 3"`, `${c} (strength 0.20): "Claim 4"`,
  '\n=== CONCESSIONS & PIVOTS ===', `${a}: a pivots`,
  '\n=== CLOSING POSITIONS ===', `${c}: c closes`, `${b}: b holds`, `${a}: a pivots`,
].join('\n');

describe('extractTranscriptHighlights (t/2778 slice 6)', () => {
  it('quotes the three AI camps by their labels and leaves everyone else out', () => {
    const seats = ['accelerationist', 'safetyist', 'skeptic'] as const;
    expect(highlights(debate(...seats), claims(...seats))).toBe(expected('Accelerationist', 'Safetyist', 'Skeptic'));
  });

  it('quotes another topic\'s camps by its labels, and not the AI ones', () => {
    expect(highlights(debate('grower', 'broker', 'critic'), claims('grower', 'broker', 'critic'), orchard)).toBe(expected('Grower', 'Broker', 'Critic'));
    expect(highlights(debate('accelerationist', 'safetyist', 'skeptic'), claims('accelerationist', 'safetyist', 'skeptic'), orchard)).toBe('');
  });

  it('is empty with no debater turns; the claims section needs claims', () => {
    expect(highlights([entry('moderator', 'statement', 'm')], [])).toBe('');
    expect(highlights([entry('skeptic', 'opening', 's')])).toBe('=== OPENING POSITIONS ===\nSkeptic: s');
  });
});

describe('summarizeArgumentNetwork (t/2778 slice 6)', () => {
  it('labels the camps and gives any other speaker by id', () => {
    const edges = [{ source: '3', target: '2', type: 'attacks', attack_type: 'rebut' }, { source: '4', target: '2', type: 'supports' }] as unknown as ArgumentNetworkEdge[];
    expect(summary(claims('accelerationist', 'safetyist', 'skeptic').filter(n => n.id !== '1'), edges)).toBe([
      'Top 4 claims by argument strength:',
      '\n[6] stranger (strength: 1.00):', '  "Claim 6"',
      '\n[2] Accelerationist (strength: 0.90):', '  "Claim 2"', '  Supported by: Skeptic: "Claim 4"', '  Attacked by: Safetyist: "Claim 3" [rebut]',
      '\n[3] Safetyist (strength: 0.70):', '  "Claim 3"', '\n[4] Skeptic (strength: 0.20):', '  "Claim 4"',
    ].join('\n'));
  });

  it('labels another topic\'s camps', () => {
    expect(summary([claim('1', 'grower', 0.5), claim('2', 'skeptic', 0.4)], [], orchard)).toBe('Top 2 claims by argument strength:\n\n[1] Grower (strength: 0.50):\n  "Claim 1"\n\n[2] skeptic (strength: 0.40):\n  "Claim 2"');
  });
});
