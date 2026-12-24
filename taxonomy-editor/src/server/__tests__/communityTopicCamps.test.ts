// @vitest-environment node
// t/1969 S5 (g) and (h): the published-taxonomy id lookup and the inquiry camp projection take their camps from the TOPIC the caller passes, not from a literal.
// A non-AI topic (camps utl and reg) shows it: its own camps are read and accepted, the AI camps are not, and one topic's cache is never served for another.
// t/3113: an inquiry answer may carry `cc` for the AI topic only.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { loadPublishedTaxonomyIds, resetPublishedTaxonomyIdsForTest } from '../community/publishedTaxonomyIds.js';
import { projectInquiryFields } from '../community/inquiryProjection.js';
import { sanitizeForCommunity } from '../community/communityProjection.js';
import { inquiryCampSet } from '../../../../lib/inquiry/index.js';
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
    const camps = inquiryCampSet(aiTopic);
    const out = projectInquiryFields(resultWith({ acc: node('acc'), saf: node('saf'), skp: node('skp'), cc: [] }), 'community', '', camps) as { grounding: { nodesByCamp: Record<string, unknown> } };
    expect(Object.keys(out.grounding.nodesByCamp).sort()).toEqual(['acc', 'cc', 'saf', 'skp']);
  });

  it.each(['acc', 'cc'])('a non-AI topic accepts its own camps and refuses %s (t/3113)', (foreign) => {
    const camps = inquiryCampSet(nonAiTopicContext());
    const ok = projectInquiryFields(resultWith({ utl: node('utl'), reg: node('reg') }), 'community', '', camps) as { grounding: { nodesByCamp: Record<string, unknown> } };
    expect(Object.keys(ok.grounding.nodesByCamp).sort()).toEqual(['reg', 'utl']);
    expect(() => projectInquiryFields(resultWith({ [foreign]: node(foreign) }), 'community', '', camps)).toThrow(expect.objectContaining({ code: 'unknown_camp_key' }));
  });

  it('a camp name of the topic never lets an unlisted field through', () => {
    const out = projectInquiryFields(resultWith({ utl: [{ ...node('utl')[0], secret: 'z' }] }), 'community', '', inquiryCampSet(nonAiTopicContext())) as { grounding: { nodesByCamp: Record<string, unknown> } };
    expect(out.grounding.nodesByCamp.utl).toEqual(node('utl'));
  });

  it('under the AI topic a non-AI camp key is refused the same way', () => {
    expect(() => projectInquiryFields(resultWith({ utl: node('utl') }), 'community', '', inquiryCampSet(aiTopic))).toThrow(/unknown camp key/);
  });
});

describe('a draft naming a camp the topic does not declare is a client error, not a fault (t/1969 S5)', () => {
  it('createDraft refuses it as a 400 under another topic', async () => {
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
    expect(out).toEqual({ ok: false, reason: 'invalid', detail: 'schema' });
  });
});

/** The AI fixture answer rewritten into the non-AI topic's camps (utl, reg). */
function energyResult(): Record<string, unknown> {
  const r = JSON.parse(JSON.stringify(makeValidResult()).replace(/\b(skp|saf)\b/g, 'utl').replace(/\bacc\b/g, 'reg')) as Record<string, unknown> & { grounding: Record<string, unknown> };
  delete r.grounding.campCoverage;
  r.grounding.nodesByCamp = { utl: [{ nodeId: 'utl-beliefs-001', label: 'L', camp: 'utl' }] };
  return r;
}
const withCamp = (camp: string): Record<string, unknown> => {
  const r = energyResult() as Record<string, unknown> & { grounding: Record<string, unknown> };
  r.grounding.nodesByCamp = { [camp]: [] };
  return r;
};

describe('the two inquiry projection callers take the topic\'s answer camps (t/3113)', () => {
  const publish = (result: Record<string, unknown>, topic = nonAiTopicContext()) => sanitizeForCommunity({ ...result, id: 'job-1', created_at: '2026-01-01T00:00:00Z' }, 'someone', 'inquiry', topic) as { grounding: { nodesByCamp: Record<string, unknown> } };
  const draft = async (result: Record<string, unknown>) => {
    const { createDraftStore } = await import('../community/draftStore.js');
    const mem = new Map<string, string>();
    const backend = {
      readFile: async (p: string) => mem.get(p) ?? null,
      writeFile: async (p: string, c: string) => { mem.set(p, c); },
      writeFileIfAbsent: async (p: string, c: string) => { mem.set(p, c); return 'created' as const; },
      deleteFile: async (p: string) => { mem.delete(p); },
      listDirectory: async () => [] as string[],
    } as never;
    const nodesById = new Map([['utl-beliefs-001', { label: 'L', camp: 'utl' }]]);
    return createDraftStore({ backend }).createDraft({ result, note: '' } as never, { nodesById, clientId: 'c1', topic: nonAiTopicContext() });
  };

  it('publishing keeps the topic\'s own camp and refuses cc and an AI camp', () => {
    expect(Object.keys(publish(energyResult()).grounding.nodesByCamp)).toEqual(['utl']);
    for (const camp of ['cc', 'acc']) expect(() => publish(withCamp(camp))).toThrow(expect.objectContaining({ code: 'unknown_camp_key' }));
  });

  it('a draft of the topic\'s own camps is accepted; cc and an AI camp are refused by the schema', async () => {
    expect((await draft(energyResult())).ok).toBe(true);
    for (const camp of ['cc', 'acc']) expect(await draft(withCamp(camp))).toEqual({ ok: false, reason: 'invalid', detail: 'schema' });
  });
});
