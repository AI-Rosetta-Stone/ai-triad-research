// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 2: characterization pins for the harvest's steelman and concept candidates, written on the ORIGINAL code (the
// built-in AI camps) before the topic's camps are passed in.
// After: the same pins on BUILTIN_AI_CONTEXT, and a three-camp non-AI pack (pack-b, orchard-trade: grower grw-, broker brk-, critic crt-).

import { describe, it, expect } from 'vitest';
import { extractSteelmanCandidates, extractConceptCandidates } from './harvestUtils.js';
import { buildHarvestOutput } from './formatters.js';
import type { DebateSession } from './types.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const LONG = 'x'.repeat(120);
const labels: Record<string, string> = {
  'acc-beliefs-001': 'Acc belief', 'saf-desires-002': 'Saf desire', 'skp-intentions-003': 'Skp intention',
  'sit-001': 'A situation', 'conflict-a': 'A conflict', 'zzz-beliefs-001': 'Unknown prefix',
  'grw-beliefs-001': 'Grw belief', 'brk-desires-001': 'Brk desire',
};
const getNodeLabel = (id: string) => labels[id] ?? null;

type Entry = { id: string; speaker: string; content: string; refs?: string[]; moves?: string[] };
const session = (entries: Entry[], anNodes: Array<{ speaker: string; text: string; refs?: string[]; src?: string }> = []) => ({
  id: 'd1', title: 'T',
  transcript: entries.map(e => ({
    id: e.id, speaker: e.speaker, type: 'statement', content: e.content,
    taxonomy_refs: (e.refs ?? []).map(node_id => ({ node_id, relevance: 'r' })),
    ...(e.moves ? { metadata: { move_types: e.moves } } : {}),
  })),
  argument_network: { nodes: anNodes.map((n, i) => ({ id: `an-${i}`, text: n.text, speaker: n.speaker, source_entry_id: n.src ?? `e-${i}`, taxonomy_refs: n.refs ?? [] })), edges: [] },
}) as unknown as DebateSession;

const steel = (entries: Entry[], camps: Parameters<typeof extractSteelmanCandidates>[2] = BUILTIN_AI_CONTEXT) => extractSteelmanCandidates(session(entries), getNodeLabel, camps);

describe('extractSteelmanCandidates on the AI camps (t/2778 slice 2)', () => {
  it('builds one candidate per other camp\'s labelled node, with every field', () => {
    expect(steel([{ id: 'e1', speaker: 'safetyist', content: LONG, refs: ['acc-beliefs-001'] }])).toEqual([{
      id: 'hs-0', targetNodeId: 'acc-beliefs-001', targetNodeLabel: 'Acc belief', attackerPov: 'safetyist',
      currentSteelman: '', proposedSteelman: '', sourceEntryId: 'e1', sourceExcerpt: LONG, checked: false, warnings: [],
    }]);
  });

  it('skips system, user, an entry with no refs, and a speaker that is not a camp', () => {
    for (const speaker of ['system', 'user', 'prometheus', 'grower', 'moderator']) {
      expect(steel([{ id: 'e1', speaker, content: LONG, refs: ['acc-beliefs-001'] }])).toEqual([]);
    }
    expect(steel([{ id: 'e1', speaker: 'skeptic', content: LONG }])).toEqual([]);
  });

  it('a short entry counts only with an attack move', () => {
    const short = 'y'.repeat(99);
    expect(steel([{ id: 'e1', speaker: 'skeptic', content: short, refs: ['acc-beliefs-001'] }])).toEqual([]);
    expect(steel([{ id: 'e1', speaker: 'skeptic', content: short, refs: ['acc-beliefs-001'], moves: ['CONCEDE'] }])).toEqual([]);
    for (const m of ['COUNTEREXAMPLE', 'REDUCE', 'DISTINGUISH', 'REFRAME']) {
      expect(steel([{ id: 'e1', speaker: 'skeptic', content: short, refs: ['acc-beliefs-001'], moves: ['CONCEDE', m] }]).map(c => c.targetNodeId)).toEqual(['acc-beliefs-001']);
    }
    expect(steel([{ id: 'e1', speaker: 'skeptic', content: 'y'.repeat(100), refs: ['acc-beliefs-001'] }])).toHaveLength(1);
  });

  it('skips its own camp\'s node, a situation, an unknown prefix and an unlabelled node; a conflict ref is kept', () => {
    const out = steel([{ id: 'e1', speaker: 'skeptic', content: LONG, refs: ['skp-intentions-003', 'sit-001', 'zzz-beliefs-001', 'saf-unlabelled-009', 'conflict-a', 'saf-desires-002'] }]);
    expect(out.map(c => [c.id, c.targetNodeId])).toEqual([['hs-0', 'conflict-a'], ['hs-1', 'saf-desires-002']]);
  });

  it('system and user never attack, even on a topic that has camps with those keys', () => {
    const odd = { id: 'odd-topic', campKeys: ['system', 'user', 'grower'], camps: [{ key: 'system', nodePrefix: 'acc-' }, { key: 'user', nodePrefix: 'saf-' }, { key: 'grower', nodePrefix: 'grw-' }] } as unknown as Parameters<typeof extractSteelmanCandidates>[2];
    expect(steel([{ id: 'e1', speaker: 'system', content: LONG, refs: ['grw-beliefs-001'] }], odd)).toEqual([]);
    expect(steel([{ id: 'e2', speaker: 'user', content: LONG, refs: ['grw-beliefs-001'] }], odd)).toEqual([]);
    expect(steel([{ id: 'e3', speaker: 'grower', content: LONG, refs: ['acc-beliefs-001', 'saf-desires-002'] }], odd).map(c => [c.attackerPov, c.targetNodeId]))
      .toEqual([['grower', 'acc-beliefs-001'], ['grower', 'saf-desires-002']]);
  });

  it('an entry with no taxonomy_refs field gives none and does not throw', () => {
    const s = session([{ id: 'e1', speaker: 'skeptic', content: LONG }]);
    delete (s.transcript[0] as { taxonomy_refs?: unknown }).taxonomy_refs;
    expect(extractSteelmanCandidates(s, getNodeLabel, BUILTIN_AI_CONTEXT)).toEqual([]);
  });

  it('cuts the excerpt at 300 characters', () => {
    expect(steel([{ id: 'e1', speaker: 'skeptic', content: 'z'.repeat(400), refs: ['acc-beliefs-001'] }])[0].sourceExcerpt).toBe('z'.repeat(300));
  });

  it('keeps one candidate per target and attacker, the longest excerpt winning and a tie keeping the first', () => {
    const out = steel([
      { id: 'e1', speaker: 'skeptic', content: 'a'.repeat(150), refs: ['acc-beliefs-001'] },
      { id: 'e2', speaker: 'skeptic', content: 'b'.repeat(200), refs: ['acc-beliefs-001'] },
      { id: 'e3', speaker: 'safetyist', content: 'c'.repeat(150), refs: ['acc-beliefs-001'] },
      { id: 'e4', speaker: 'safetyist', content: 'd'.repeat(150), refs: ['acc-beliefs-001'] },
    ]);
    expect(out.map(c => [c.id, c.sourceEntryId, c.attackerPov])).toEqual([['hs-1', 'e2', 'skeptic'], ['hs-2', 'e3', 'safetyist']]);
  });
});

const concepts = (nodes: Array<{ speaker: string; text: string; refs?: string[]; src?: string }>, camps: Parameters<typeof extractConceptCandidates>[2] = BUILTIN_AI_CONTEXT) =>
  extractConceptCandidates(session([], nodes), new Set(), camps);

describe('extractConceptCandidates on the AI camps (t/2778 slice 2)', () => {
  const TEXT = 'A claim that is long enough to count here';

  it('builds a candidate from an unmapped claim, with every field; a camp speaker is shown by the camp label', () => {
    expect(concepts([{ speaker: 'accelerationist', text: TEXT, src: 'e9' }])).toEqual([{
      id: 'hn-0', text: TEXT, speaker: 'Accelerationist', sourceEntryId: 'e9', suggestedLabel: '', suggestedDescription: '',
      suggestedPov: 'accelerationist', suggestedCategory: 'Intentions', checked: false, warnings: [],
    }]);
    expect(concepts([{ speaker: 'safetyist', text: TEXT }, { speaker: 'skeptic', text: TEXT }]).map(c => [c.id, c.speaker, c.suggestedPov]))
      .toEqual([['hn-0', 'Safetyist', 'safetyist'], ['hn-1', 'Skeptic', 'skeptic']]);
  });

  it('a speaker that is not a camp is shown as itself and suggested as a situation', () => {
    expect(concepts([{ speaker: 'grower', text: TEXT }, { speaker: 'moderator', text: TEXT }, { speaker: 'prometheus', text: TEXT }]).map(c => [c.speaker, c.suggestedPov]))
      .toEqual([['grower', 'situations'], ['moderator', 'situations'], ['prometheus', 'situations']]);
  });

  it('skips a claim with refs and one under 30 characters; no network gives none', () => {
    expect(concepts([{ speaker: 'skeptic', text: TEXT, refs: ['skp-intentions-003'] }, { speaker: 'skeptic', text: 'y'.repeat(29) }, { speaker: 'skeptic', text: 'y'.repeat(30) }]).map(c => c.id)).toEqual(['hn-0']);
    expect(concepts([])).toEqual([]);
    expect(extractConceptCandidates({ ...session([]), argument_network: undefined } as unknown as DebateSession, new Set(), BUILTIN_AI_CONTEXT)).toEqual([]);
  });
});

describe('buildHarvestOutput carries both lists (t/2778 slice 2)', () => {
  it('steelmans and concepts come from the same extractors', () => {
    const s = session([{ id: 'e1', speaker: 'safetyist', content: LONG, refs: ['acc-beliefs-001'] }], [{ speaker: 'skeptic', text: 'A claim that is long enough to count here' }]);
    const out = buildHarvestOutput(s, getNodeLabel, new Set(), BUILTIN_AI_CONTEXT) as { steelmans: unknown[]; concepts: unknown[] };
    expect(out.steelmans).toEqual(extractSteelmanCandidates(s, getNodeLabel, BUILTIN_AI_CONTEXT));
    expect(out.concepts).toEqual(extractConceptCandidates(s, new Set(), BUILTIN_AI_CONTEXT));
    expect(out.steelmans).toHaveLength(1);
    expect(out.concepts).toHaveLength(1);
  });

  it('passes its camps to both extractors', () => {
    const s = session([{ id: 'e1', speaker: 'grower', content: LONG, refs: ['brk-desires-001'] }], [{ speaker: 'critic', text: 'A claim that is long enough to count here' }]);
    const out = buildHarvestOutput(s, getNodeLabel, new Set(), orchard) as { steelmans: Array<{ attackerPov: string }>; concepts: Array<{ suggestedPov: string }> };
    expect(out.steelmans.map(c => c.attackerPov)).toEqual(['grower']);
    expect(out.concepts.map(c => c.suggestedPov)).toEqual(['critic']);
  });
});

describe('the harvest on another topic\'s camps (t/2778 slice 2: orchard-trade)', () => {
  it('a pack camp attacks another pack camp\'s node; its own node, an AI node and an AI speaker are skipped', () => {
    const out = steel([
      { id: 'e1', speaker: 'grower', content: LONG, refs: ['grw-beliefs-001', 'brk-desires-001', 'acc-beliefs-001'] },
      { id: 'e2', speaker: 'skeptic', content: LONG, refs: ['grw-beliefs-001'] },
    ], orchard);
    expect(out.map(c => [c.attackerPov, c.targetNodeId, c.targetNodeLabel])).toEqual([['grower', 'brk-desires-001', 'Brk desire']]);
  });

  it('a pack camp speaker is shown by its camp label and suggested as its camp; an AI speaker is a situation', () => {
    const TEXT = 'A claim that is long enough to count here';
    expect(concepts([{ speaker: 'grower', text: TEXT }, { speaker: 'broker', text: TEXT }, { speaker: 'accelerationist', text: TEXT }], orchard).map(c => [c.speaker, c.suggestedPov]))
      .toEqual([['Grower', 'grower'], ['Broker', 'broker'], ['accelerationist', 'situations']]);
  });
});
