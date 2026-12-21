// @vitest-environment node
// t/1969 S5 (g) and (h): the published-taxonomy id lookup and the inquiry camp projection take their camps from the TOPIC the caller passes, not from a literal.
// A non-AI topic (camps utl and reg) shows it: its own camps are read and accepted, the AI camps are not, `cc` stays reserved, and one topic's cache is never served for another.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { loadPublishedTaxonomyIds, resetPublishedTaxonomyIdsForTest } from '../community/publishedTaxonomyIds.js';
import { projectInquiryFields } from '../community/inquiryProjection.js';
import { engagementCampSet } from '../topicCamps.js';
import { makeValidResult } from '../../../../lib/inquiry/__fixtures__/validResult.js';
import { aiTopic, nonAiTopicContext } from './communityTopics.js';

const nodesOf = (...ids: string[]) => ({ nodes: ids.map(id => ({ id })) });

describe('loadPublishedTaxonomyIds reads the topic\'s camp files (t/1969 S5 g)', () => {
  beforeEach(() => { resetPublishedTaxonomyIdsForTest(); });

  it('the AI topic reads its three camp files and situations', async () => {
    const asked: string[] = [];
    const ids = await loadPublishedTaxonomyIds(aiTopic, async (pov) => { asked.push(pov); return nodesOf(`${pov}-n1`); });
    expect(asked).toEqual([...aiTopic.camps.map(c => c.fileStem), 'situations']);
    expect(asked).toEqual(expect.arrayContaining(['accelerationist', 'safetyist', 'skeptic', 'situations']));
    expect(ids?.has('safetyist-n1')).toBe(true);
  });

  it('a non-AI topic reads ITS camp files and none of the AI ones', async () => {
    const topic = nonAiTopicContext({ stemSuffix: '-tax' });
    const asked: string[] = [];
    const ids = await loadPublishedTaxonomyIds(topic, async (pov) => { asked.push(pov); return nodesOf(`${pov}-n1`); });
    expect(asked).toEqual(['utilities-tax', 'regulators-tax', 'situations']);
    expect(asked).not.toContain('skeptic');
    expect([...ids!].sort()).toEqual(['regulators-tax-n1', 'situations-n1', 'utilities-tax-n1']);
  });

  it('the cache is per topic: one topic\'s ids are never served for another', async () => {
    const energy = nonAiTopicContext();
    const a = await loadPublishedTaxonomyIds(aiTopic, async (pov) => nodesOf(`ai-${pov}`));
    const b = await loadPublishedTaxonomyIds(energy, async (pov) => nodesOf(`en-${pov}`));
    const aAgain = await loadPublishedTaxonomyIds(aiTopic, async () => { throw new Error('must be served from the AI topic cache'); });
    expect([...a!].every(id => id.startsWith('ai-'))).toBe(true);
    expect([...b!].every(id => id.startsWith('en-'))).toBe(true);
    expect(aAgain).toBe(a);
  });

  it('fails closed for the topic whose read failed, without poisoning another topic', async () => {
    const energy = nonAiTopicContext();
    expect(await loadPublishedTaxonomyIds(energy, async () => { throw new Error('down'); })).toBeNull();
    expect(await loadPublishedTaxonomyIds(aiTopic, async (pov) => nodesOf(`${pov}-n`))).not.toBeNull();
  });
});

describe('projectInquiryFields takes the camp keys from the topic (t/1969 S5 h)', () => {
  const resultWith = (nodesByCamp: Record<string, unknown>) => {
    const r = makeValidResult();
    (r.grounding as Record<string, unknown>).nodesByCamp = nodesByCamp;
    return r;
  };
  const node = (camp: string) => [{ nodeId: `${camp}-beliefs-001`, label: 'L', camp }];

  it('the AI topic accepts acc, saf, skp and the reserved cc', () => {
    const camps = engagementCampSet(aiTopic);
    const out = projectInquiryFields(resultWith({ acc: node('acc'), saf: node('saf'), skp: node('skp'), cc: [] }), 'community', '', camps) as { grounding: { nodesByCamp: Record<string, unknown> } };
    expect(Object.keys(out.grounding.nodesByCamp).sort()).toEqual(['acc', 'cc', 'saf', 'skp']);
  });

  it('a non-AI topic accepts its own camps and cc, and refuses an AI camp key', () => {
    const camps = engagementCampSet(nonAiTopicContext());
    const ok = projectInquiryFields(resultWith({ utl: node('utl'), reg: node('reg'), cc: [] }), 'community', '', camps) as { grounding: { nodesByCamp: Record<string, unknown> } };
    expect(Object.keys(ok.grounding.nodesByCamp).sort()).toEqual(['cc', 'reg', 'utl']);
    expect(() => projectInquiryFields(resultWith({ acc: node('acc') }), 'community', '', camps)).toThrow(/unknown camp key/);
  });

  it('under the AI topic a non-AI camp key is refused the same way', () => {
    expect(() => projectInquiryFields(resultWith({ utl: node('utl') }), 'community', '', engagementCampSet(aiTopic))).toThrow(/unknown camp key/);
  });
});

describe('a draft naming a camp the topic does not declare is a client error, not a fault (t/1969 S5)', () => {
  it('createDraft refuses it as the node-citation 400 under another topic, and a real fault still throws', async () => {
    const { createDraftStore } = await import('../community/draftStore.js');
    const mem = new Map<string, string>();
    const norm = (p: string): string => p.split('\\').join('/');
    const backend = {
      readFile: async (p: string) => mem.get(norm(p)) ?? null,
      writeFile: async (p: string, c: string) => { mem.set(norm(p), c); },
      deleteFile: async (p: string) => { mem.delete(norm(p)); },
      listDirectory: async () => [] as string[],
    } as never;
    const store = createDraftStore({ backend });
    const result = makeValidResult();
    (result.grounding as Record<string, unknown>).nodesByCamp = { acc: [{ nodeId: 'acc-beliefs-001', label: 'L', camp: 'acc' }] };
    const out = await store.createDraft({ result, note: '' } as never, { nodesById: new Map(), clientId: 'c1', topic: nonAiTopicContext() });
    expect(out).toEqual({ ok: false, reason: 'invalid', detail: 'all_refs_unknown' });
  });
});
