// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../errors.js';
import { loadUsageRegistry } from '../../ai-client/usageTypes.js';
import {
  RELATION_SYSTEM_PROMPT, RELATION_PROMPT, RELATION_PROMPT_HASH, buildRelationMessage, parseRelations, judgeRelations, servedRelation,
  type RelationNode, type RelationClaim,
} from './relation.js';

const node: RelationNode = { id: 'saf-beliefs-296', label: 'Inequality erodes democracy', definition: 'Concentrated wealth weakens institutions.', includes: ['wealth capture of politics'], excludes: 'tax rates as such' };
const claims: RelationClaim[] = [
  { proposition: 'Wealth concentration raises lobbying capture.', evidence: [{ id: 's4', text: 'Lobbying rose with concentration.' }, { id: 's5', text: 'Who is meant.', referent: true }] },
  { proposition: 'Top tax rates fell after 1980.', evidence: [{ id: 's9', text: 'Rates fell.' }] },
  { proposition: 'Voters distrust parties.', evidence: [{ id: 's2', text: 'Trust is low.' }] },
];
const reply = (rels: unknown[]) => JSON.stringify({ relations: rels });

describe('the relation prompt', () => {
  it('is the spec text verbatim, with the reply format and a stable hash', () => {
    expect(RELATION_SYSTEM_PROMPT).toBe(
      'You receive one taxonomy node (definition, includes, excludes) and numbered claims with their evidence. ' +
      'For each claim give its relation to the node: `direct_support` (the claim, as stated, is a reason to hold the node), `direct_opposition` (as stated, a reason against it), `indirect` (relevant only through an inference the document does not make), or `unrelated`. ' +
      "Sharing a topic is not a relation. A claim that falls under the node's excludes is `unrelated`. " +
      'Return only the claims that are not `unrelated`, each with the claim words and node words that decide it, at most 15 words.',
    );
    expect(RELATION_PROMPT.startsWith(RELATION_SYSTEM_PROMPT)).toBe(true);
    expect(RELATION_PROMPT).toContain('{"relations":[{"n":<claim number as shown>,"relation":"direct_support|direct_opposition|indirect","why":"<=15 words"}]}');
    expect(RELATION_PROMPT_HASH).toMatch(/^[0-9a-f]{64}$/);
  });

  // The hash is the cache key: it covers the whole prompt (system text and reply format), and a one-word edit of either must change it.
  it('the hash is the sha256 of the WHOLE prompt and equals the recorded value', () => {
    expect(RELATION_PROMPT_HASH).toBe(createHash('sha256').update(RELATION_PROMPT).digest('hex'));
    expect(RELATION_PROMPT_HASH).not.toBe(createHash('sha256').update(RELATION_SYSTEM_PROMPT).digest('hex'));
    // Recorded 2026-12-09 (t/1272). Changing the prompt or the format changes this value on purpose: update it with the cache in mind.
    expect(RELATION_PROMPT_HASH).toBe('b3b9d83a5be53d36580c05ed95baa2dfa8d254f78399b518b797136c76328107');
  });

  it('the system text is the spec text: Appendix A of claim-extraction-spec-r5.md, read from the research tree', () => {
    const specPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../research/comp-linguist/docs/claim-extraction-spec-r5.md');
    const lines = fs.readFileSync(specPath, 'utf8').replace(/\r\n/g, '\n').split('\n');
    const at = lines.findIndex(l => l.startsWith('**Relation judge (step 7, system).**'));
    expect(at).toBeGreaterThan(0);
    const quote: string[] = [];
    for (let i = at + 1; i < lines.length; i++) {
      if (lines[i].trim() === '') { if (quote.length > 0) break; continue; }
      if (!lines[i].startsWith('>')) break;
      quote.push(lines[i].replace(/^>\s?/, '').trim());
    }
    expect(quote.join(' ').replace(/\s+/g, ' ')).toBe(RELATION_SYSTEM_PROMPT);
  });
});

describe('buildRelationMessage', () => {
  it('names the node with its definition, includes and excludes, then numbers the claims from 1 with their evidence', () => {
    const m = buildRelationMessage(node, claims);
    expect(m).toContain('NODE: Inequality erodes democracy');
    expect(m).toContain('Definition: Concentrated wealth weakens institutions.');
    expect(m).toContain('Includes: wealth capture of politics');
    expect(m).toContain('Excludes: tax rates as such');
    expect(m).toContain('1. Wealth concentration raises lobbying capture.');
    expect(m).toContain('   evidence [s4]: Lobbying rose with concentration.');
    expect(m).toContain('   evidence [s5] (referent_context): Who is meant.');
    expect(m).toContain('3. Voters distrust parties.');
    expect(m).not.toContain('saf-beliefs-296'); // the id is not shown: the model has nothing to echo back
  });
  it('says so when includes or excludes are not stated, and joins a list', () => {
    const m = buildRelationMessage({ ...node, includes: undefined, excludes: ['a', 'b'] }, claims);
    expect(m).toContain('Includes: (none stated)');
    expect(m).toContain('Excludes: a; b');
    expect(buildRelationMessage({ ...node, excludes: undefined }, claims)).toContain('Excludes: (none stated)');
    expect(buildRelationMessage({ ...node, excludes: ['  '] }, claims)).toContain('Excludes: (none stated)');
  });
});

describe('parseRelations', () => {
  it('maps claim numbers (1-based) to relation and reason', () => {
    const p = parseRelations(reply([{ n: 1, relation: 'direct_support', why: 'lobbying rose with concentration' }, { n: 3, relation: 'indirect', why: 'trust' }]), 3);
    expect(p).toEqual({ ok: true, relations: new Map([[1, { relation: 'direct_support', why: 'lobbying rose with concentration' }], [3, { relation: 'indirect', why: 'trust' }]]) });
  });
  it('accepts an empty list (every claim unrelated) and a listed unrelated; a fenced reply is not repaired (CL amendment, t/1272#17)', () => {
    expect(parseRelations(reply([]), 3)).toMatchObject({ ok: true });
    expect(parseRelations(reply([{ n: 2, relation: 'unrelated' }]), 3)).toMatchObject({ ok: true });
    expect(parseRelations('```json\n' + reply([]) + '\n```', 3).ok).toBe(false);
  });
  it.each([
    ['not json', 'not json at all'],
    ['no list', JSON.stringify({ claims: [] })],
    ['a number out of range (0)', reply([{ n: 0, relation: 'indirect' }])],
    ['a number out of range (4 of 3)', reply([{ n: 4, relation: 'indirect' }])],
    ['a number that is not an integer', reply([{ n: 1.5, relation: 'indirect' }])],
    ['a number as a string', reply([{ n: '1', relation: 'indirect' }])],
    ['an unknown relation', reply([{ n: 1, relation: 'supports' }])],
    ['a repeated number', reply([{ n: 1, relation: 'indirect' }, { n: 1, relation: 'direct_support' }])],
  ])('is a problem, not a guess: %s', (_name, raw) => {
    expect(parseRelations(raw, 3).ok).toBe(false);
  });
});

describe('the claims.relation usage (CL amendment, t/1272#17)', () => {
  const usage = loadUsageRegistry(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'))['claims.relation'];
  it('pins the response schema: relations[{n, relation (the three), why}], all required', () => {
    const schema = usage.responseSchema as { required: string[]; properties: { relations: { type: string; items: { required: string[]; properties: { relation: { enum: string[] } } } } } };
    expect(usage.jsonMode).toBe(true);
    expect(schema.required).toEqual(['relations']);
    expect(schema.properties.relations.type).toBe('array');
    expect(schema.properties.relations.items.required).toEqual(['n', 'relation', 'why']);
    expect(schema.properties.relations.items.properties.relation.enum).toEqual(['direct_support', 'direct_opposition', 'indirect']);
  });
});

describe('judgeRelations', () => {
  const deps = (call: ReturnType<typeof vi.fn>) => ({ model: 'm-strong', call: call as never, warn: vi.fn() });

  it('makes one call with the spec prompt and returns one result per claim in order, unlisted claims unrelated', async () => {
    const call = vi.fn(async () => reply([{ n: 1, relation: 'direct_support', why: 'capture' }, { n: 3, relation: 'indirect', why: 'trust' }]));
    const out = await judgeRelations(node, claims, deps(call));
    expect(out).toEqual([
      { index: 0, relation: 'direct_support', why: 'capture' },
      { index: 1, relation: 'unrelated', why: '' },
      { index: 2, relation: 'indirect', why: 'trust' },
    ]);
    expect(call).toHaveBeenCalledTimes(1);
    const req = call.mock.calls[0][0] as { model: string; system: string; user: string };
    expect(req.model).toBe('m-strong');
    expect(req.system).toBe(RELATION_PROMPT);
    expect(req.user).toBe(buildRelationMessage(node, claims));
  });

  it('retries once on an unusable reply and uses the second, logging a WARN with the reply head', async () => {
    const call = vi.fn().mockResolvedValueOnce('sorry, here are the claims: 1 and 3').mockResolvedValueOnce(reply([{ n: 2, relation: 'direct_opposition', why: 'rates fell' }]));
    const d = deps(call);
    const out = await judgeRelations(node, claims, d);
    expect(out.map(r => r.relation)).toEqual(['unrelated', 'direct_opposition', 'unrelated']);
    expect(call).toHaveBeenCalledTimes(2);
    expect(d.warn).toHaveBeenCalledTimes(1);
    expect(String(d.warn.mock.calls[0][0])).toContain('sorry, here are');
  });

  it('retries a number out of range, and a thrown call, once each', async () => {
    const call = vi.fn().mockRejectedValueOnce(new Error('429')).mockResolvedValueOnce(reply([{ n: 9, relation: 'indirect' }]));
    await expect(judgeRelations(node, claims, deps(call))).rejects.toBeInstanceOf(ActionableError);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('throws an ActionableError after two unusable replies and never guesses a relation', async () => {
    const call = vi.fn(async () => 'nope');
    await expect(judgeRelations(node, claims, deps(call))).rejects.toThrow(/no usable reply twice/);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('counts each re-call through onRecall: none on a first success, one after an unusable reply, and never a third call', async () => {
    const ok = vi.fn(async () => reply([]));
    const onRecall = vi.fn();
    await judgeRelations(node, claims, { ...deps(ok), onRecall });
    expect(onRecall).not.toHaveBeenCalled();
    const bad = vi.fn(async () => 'nope');
    await expect(judgeRelations(node, claims, { ...deps(bad), onRecall })).rejects.toThrow();
    expect(bad).toHaveBeenCalledTimes(2);
    expect(onRecall).toHaveBeenCalledTimes(1);
  });

  it('makes no call for no claims', async () => {
    const call = vi.fn();
    expect(await judgeRelations(node, [], deps(call))).toEqual([]);
    expect(call).not.toHaveBeenCalled();
  });

  it('takes the node id from the caller: a model that echoes another id changes nothing', async () => {
    const call = vi.fn(async () => JSON.stringify({ node: 'acc-beliefs-001', relations: [{ n: 1, relation: 'direct_support', node_id: 'acc-beliefs-001', why: 'x' }] }));
    const out = await judgeRelations(node, claims, deps(call));
    expect(out[0]).toEqual({ index: 0, relation: 'direct_support', why: 'x' });
    expect(JSON.stringify(out)).not.toContain('acc-beliefs-001');
  });
});

describe('servedRelation (D-64: no support or dispute label ships)', () => {
  it('shows a direct relation as mentions, in either direction, and shows indirect and unrelated not at all', () => {
    expect(servedRelation('direct_support')).toBe('mentions');
    expect(servedRelation('direct_opposition')).toBe('mentions');
    expect(servedRelation('indirect')).toBeNull();
    expect(servedRelation('unrelated')).toBeNull();
  });
});
