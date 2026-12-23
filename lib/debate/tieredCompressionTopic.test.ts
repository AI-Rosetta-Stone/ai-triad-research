// t/2880 (TL review of #8340): tiered compression and the stored synthesis summaries label seats from the debate's topic, never the AI table.
// The `skeptic` seat below collides with an AI camp key on purpose: it must carry the pack's label, so reading the AI table cannot pass by accident.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMediumTierSummary, buildDistantTierSummary, formatTieredTranscript } from './tieredCompression.js';
import { SynthesisPipeline, type SynthesisContext } from './synthesisPipeline.js';
import { createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { POVER_INFO } from './types.js';
import type { ArgumentNetworkEdge, ArgumentNetworkNode, CommitmentStore, TranscriptEntry, UnansweredClaimEntry } from './types.js';
import type { CampSlice } from './campSlice.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });
const DOUBTER = 'Orchard Doubter';
const camps = { id: orchard.id, campKeys: [...orchard.campKeys, 'skeptic'], camps: [...orchard.camps, { key: 'skeptic', label: DOUBTER }] } as unknown as CampSlice;
const AI_SKEPTIC = POVER_INFO.skeptic.label;

const entry = (id: string, speaker: string): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker, content: `text ${id}`, taxonomy_refs: [] }) as unknown as TranscriptEntry;
const node = (id: string, speaker: string, source: string): ArgumentNetworkNode =>
  ({ id, speaker, text: `claim ${id}`, source_entry_id: source, taxonomy_refs: [], turn_number: 1, base_strength: 0.9, computed_strength: 0.9 }) as unknown as ArgumentNetworkNode;
const edge = (source: string, target: string): ArgumentNetworkEdge =>
  ({ id: `${source}-${target}`, source, target, type: 'attacks', attack_type: 'rebut' }) as ArgumentNetworkEdge;

const nodes = [node('n1', 'grower', 'e1'), node('n2', 'skeptic', 'e2')];
const edges = [edge('n2', 'n1')];
const commitments: Record<string, CommitmentStore> = { skeptic: { asserted: [], conceded: ['a point'], challenged: ['another'] } } as never;
const unanswered = [{ claim_id: 'n2', claim_text: 'open claim', speaker: 'skeptic' }] as unknown as UnansweredClaimEntry[];

describe('tiered compression labels seats from a non-AI topic', () => {
  it('medium tier: claims and concessions carry the pack labels', () => {
    const out = buildMediumTierSummary([entry('e1', 'grower'), entry('e2', 'skeptic')], nodes, edges, commitments, camps);
    expect(out).toContain("Grower's key claims:");
    expect(out).toContain(`${DOUBTER}'s key claims:`);
    expect(out).toContain(`${DOUBTER} conceded: a point`);
    expect(out).not.toContain(AI_SKEPTIC);
  });

  it('distant tier: concessions, strongest claims, unanswered claims and the attack line carry the pack labels', () => {
    const out = buildDistantTierSummary(nodes, edges, commitments, camps, undefined, unanswered);
    expect(out).toContain(`${DOUBTER} has conceded 1 point(s)`);
    expect(out).toContain(`${DOUBTER} has challenged 1 point(s)`);
    expect(out).toContain('[Grower, 0.90] claim n1');
    expect(out).toContain(`[${DOUBTER}] open claim`);
    expect(out).toContain(`  - ${DOUBTER} rebuts Grower:`);
    expect(out).not.toContain(AI_SKEPTIC);
  });

  it('a recent turn in the formatted transcript carries the pack label', () => {
    const out = formatTieredTranscript([entry('e1', 'grower'), entry('e2', 'skeptic')], [], [], [], {}, camps);
    expect(out).toContain('Grower: text e1');
    expect(out).toContain(`${DOUBTER}: text e2`);
    expect(out).not.toContain(AI_SKEPTIC);
  });
});

describe('the synthesis pipeline stores its summaries with the topic labels', () => {
  it('compressContext uses ctx.camps for the medium and distant summaries', async () => {
    const transcript = Array.from({ length: 24 }, (_, i) => entry(`e${i + 1}`, i % 2 ? 'skeptic' : 'grower'));
    const session = {
      id: 'd1', transcript, context_summaries: [] as { summary: string; tier: string }[],
      argument_network: { nodes: transcript.map((t, i) => node(`n${i + 1}`, t.speaker, t.id)), edges: [] },
      commitments,
    };
    const ctx = { camps, session, config: { model: 'm' }, progress: vi.fn(), warn: vi.fn(), checkAborted: vi.fn() } as unknown as SynthesisContext;
    await new SynthesisPipeline(ctx).compressContext();
    expect(session.context_summaries.map(s => s.tier)).toEqual(['medium', 'distant']);
    for (const s of session.context_summaries) {
      expect(s.summary).toContain(DOUBTER);
      expect(s.summary).toContain('Grower');
      expect(s.summary).not.toContain(AI_SKEPTIC);
    }
  });
});

describe('the distant tier words an attack edge with no attack_type (t/2880)', () => {
  it("says 'attacks', not 'attackss'", () => {
    const bare = { id: 'x', source: 'n2', target: 'n1', type: 'attacks' } as ArgumentNetworkEdge;
    const out = buildDistantTierSummary(nodes, [bare], {}, camps);
    expect(out).toContain(`  - ${DOUBTER} attacks Grower:`);
    expect(out).not.toContain('attackss');
  });
});
