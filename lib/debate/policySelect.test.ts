import { describe, expect, it, beforeEach } from 'vitest';
import { selectPolicyActions, policyQueryText, policySectionLines, rankPolicyActionsByEmbedding } from './policySelect.js';
import { setGlobalRecorder } from '../flight-recorder/index.js';

const registry = [
  { id: 'pol-001', action: 'Retraining programmes for displaced workers' },
  { id: 'pol-002', action: 'Taxation of AI profits to fund transition' },
  { id: 'pol-003', action: 'Mandatory pre-deployment evaluations for dangerous capabilities' },
  { id: 'pol-004', action: 'Licensing regime for frontier model developers' },
  { id: 'pol-005', action: 'Copyright reform for training data' },
];
const events: { level?: string; message?: string }[] = [];
beforeEach(() => { events.length = 0; setGlobalRecorder({ record: (e: never) => { events.push(e); } } as never); });

describe('selectPolicyActions (t/2892)', () => {
  it('ranks by overlap with the topic, not registry order', () => {
    const r = selectPolicyActions(registry, 'Legal limits on dangerous AI capabilities and frontier model licensing', 2);
    expect(r.policies.map(p => p.id)).toEqual(['pol-004', 'pol-003']);
  });
  it('keeps registry order for ties', () => {
    const tied = [{ id: 'a', action: 'licensing regime' }, { id: 'b', action: 'licensing regime' }, { id: 'c', action: 'whale song' }];
    expect(selectPolicyActions(tied, 'licensing regime', 2).policies.map(p => p.id)).toEqual(['a', 'b']);
  });
  it('with no query it is the old behaviour, silently', () => {
    expect(selectPolicyActions(registry, undefined, 2).policies.map(p => p.id)).toEqual(['pol-001', 'pol-002']);
    expect(events).toEqual([]);
  });
  it('falls back to registry order with a WARN when nothing matches or the query has no words', () => {
    expect(selectPolicyActions(registry, 'quantum gravity', 2).policies.map(p => p.id)).toEqual(['pol-001', 'pol-002']);
    expect(selectPolicyActions(registry, 'a of', 2).policies.map(p => p.id)).toEqual(['pol-001', 'pol-002']);
    expect(events.filter(e => e.level === 'warn')).toHaveLength(2);
  });
  it('counts only matching entries as matched, so filler is never starred', () => {
    const r = selectPolicyActions(registry, 'licensing regime for developers', 4);
    expect(r.matched).toBe(1);
    expect(r.policies).toHaveLength(4);
    expect(r.policies[0].id).toBe('pol-004');
  });
  it('a URL-only topic is ranked by its title and description, not by the address', () => {
    const q = policyQueryText(['Discuss: https://example.org/report', 'Frontier model licensing regimes', 'The report argues for licensing of frontier developers.', undefined]);
    expect(q).not.toContain('example');
    expect(selectPolicyActions(registry, q, 1).policies[0].id).toBe('pol-004');
  });
  // Real stored URL-only topics (ai-triad-data/debates): debate-45fe1397 has an AI-drafted title and description;
  // debate-220842bf has only a fallback title (the address); most older ones have neither.
  const urlTopic = {
    final: 'Discuss: https://openintelligence.foundation/protect-open-models/',
    title: 'Open Letter on the TRACE Act and Open Source AI',
    description: 'This source is an open letter and public petition addressed to the United States Congress by the Open Intelligence Foundation. The author argues that proposed artificial intelligence legislation, particularly the TRACE Act, threatens constitutional freedoms, scientific freedom, and technological independence. The text makes the case that AI models constitute protected expression under the First Amendment and that open-source AI benefits society by supporting competition, education, and independent research.',
  };
  const openModels = [
    { id: 'pol-a', action: 'Retraining programmes for displaced workers' },
    { id: 'pol-b', action: 'Protect open-source AI research from restrictive legislation' },
    { id: 'pol-c', action: 'Taxation of AI profits to fund transition' },
  ];
  it('a stored URL-only topic with an AI-drafted title and description gets a non-empty query and a matched policy', () => {
    const q = policyQueryText([urlTopic.final, urlTopic.title, urlTopic.description, undefined]);
    expect(q).not.toMatch(/https?:/);
    const r = selectPolicyActions(openModels, q, 2);
    expect(r.matched).toBeGreaterThan(0);
    expect(r.policies[0].id).toBe('pol-b');
  });
  it('a stored URL-only topic with no title, description or background still falls back, with a WARN', () => {
    const q = policyQueryText(['Discuss: https://blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait/', undefined, undefined, undefined]);
    const r = selectPolicyActions(openModels, q, 2);
    expect(r.matched).toBe(0);
    expect(r.policies.map(p => p.id)).toEqual(['pol-a', 'pol-b']);
    expect(events.some(e => e.level === 'warn')).toBe(true);
  });
});

// Quality's test-gap finding on #8284: the rendered section (star count, header, no-query output).
describe('policySectionLines (t/2892)', () => {
  const five = [
    { id: 'pol-1', action: 'Licensing regime for frontier developers' },
    { id: 'pol-2', action: 'Retraining programmes for displaced workers' },
    { id: 'pol-3', action: 'Taxation of AI profits' },
    { id: 'pol-4', action: 'Copyright reform for training data' },
    { id: 'pol-5', action: 'Whale song protection' },
  ];
  const HEADER = '=== POLICY ACTIONS (reference by pol-NNN ID when relevant) ===';
  const LEGEND = '(★ = most relevant to current topic)';
  const entryLines = (lines: string[]) => lines.filter(l => /\[pol-\d+\]/.test(l));

  it('one matching action: one star on the matched action, which is listed first; the header is present; the rest unstarred', () => {
    const lines = policySectionLines(five, { policyQuery: 'frontier licensing regime', policyMax: 5 });
    expect(entryLines(lines)).toEqual([
      '★ [pol-1] Licensing regime for frontier developers',
      '  [pol-2] Retraining programmes for displaced workers',
      '  [pol-3] Taxation of AI profits',
      '  [pol-4] Copyright reform for training data',
      '  [pol-5] Whale song protection',
    ]);
    expect(lines).toContain(HEADER);
    expect(lines).toContain(LEGEND);
  });
  it('two matching actions: exactly two stars', () => {
    const lines = policySectionLines(five, { policyQuery: 'frontier licensing and retraining workers', policyMax: 5 });
    expect(entryLines(lines).filter(l => l.startsWith('★ '))).toHaveLength(2);
  });
  it('four matching actions: three stars (the cap)', () => {
    const lines = policySectionLines(five, { policyQuery: 'licensing frontier retraining workers taxation profits copyright training data', policyMax: 5 });
    expect(entryLines(lines).filter(l => l.startsWith('★ '))).toHaveLength(3);
    expect(lines).toContain(LEGEND);
  });
  it('nothing matches (fallback): no star and no legend, registry order, WARN', () => {
    const lines = policySectionLines(five, { policyQuery: 'quantum gravity', policyMax: 3 });
    expect(entryLines(lines)).toEqual([
      '  [pol-1] Licensing regime for frontier developers',
      '  [pol-2] Retraining programmes for displaced workers',
      '  [pol-3] Taxation of AI profits',
    ]);
    expect(lines).not.toContain(LEGEND);
    expect(events.some(e => e.level === 'warn')).toBe(true);
  });
  it('no query (what the desktop callers pass): the old output, byte for byte', () => {
    expect(policySectionLines(five, {})).toEqual([
      '',
      HEADER,
      'These are concrete policy actions identified in the research. When your argument supports or opposes a specific policy, reference its ID in your policy_refs.',
      LEGEND,
      '★ [pol-1] Licensing regime for frontier developers',
      '★ [pol-2] Retraining programmes for displaced workers',
      '★ [pol-3] Taxation of AI profits',
      '  [pol-4] Copyright reform for training data',
      '  [pol-5] Whale song protection',
    ]);
  });
  it('no query and three or fewer policies: all starred, no legend, as before', () => {
    const lines = policySectionLines(five.slice(0, 3), {});
    expect(entryLines(lines).every(l => l.startsWith('★ '))).toBe(true);
    expect(lines).not.toContain(LEGEND);
  });
  it('povs are appended to the line, and the section is empty when disabled or the registry is empty', () => {
    expect(policySectionLines([{ id: 'pol-9', action: 'X', source_povs: ['safetyist', 'skeptic'] }], {}).pop()).toBe('★ [pol-9] X (safetyist, skeptic)');
    expect(policySectionLines(five, { policyEnabled: false })).toEqual([]);
    expect(policySectionLines([], {})).toEqual([]);
    expect(policySectionLines(undefined, {})).toEqual([]);
  });
});

describe('rankPolicyActionsByEmbedding (t/2895)', () => {
  const reg = [
    { id: 'pol-a', action: 'Retraining programmes for displaced workers' },
    { id: 'pol-b', action: 'Licensing regime for frontier developers' },
    { id: 'pol-c', action: 'Taxation of AI profits' },
  ];
  const vec = { 'pol-a': { vector: [0, 1] }, 'pol-b': { vector: [1, 0] }, 'pol-c': { vector: [0.7, 0.7] } };

  it('ranks by cosine to the topic vector', () => {
    const r = rankPolicyActionsByEmbedding(reg, 'licensing', [1, 0], vec, 2);
    expect(r.policies.map(p => p.id)).toEqual(['pol-b', 'pol-c']);
    expect(r.matched).toBe(2);
  });
  it('WARNs and uses word overlap when there is no topic vector', () => {
    const r = rankPolicyActionsByEmbedding(reg, 'licensing regime', undefined, vec, 1);
    expect(r.policies[0].id).toBe('pol-b');
    expect(events.some(e => e.level === 'warn' && e.message?.includes('embedding rank'))).toBe(true);
  });
  it('a topic vector of another length counts as no embedding: word overlap, with a WARN', () => {
    const r = rankPolicyActionsByEmbedding(reg, 'licensing regime', [1, 0, 0], vec, 1);
    expect(r.policies[0].id).toBe('pol-b');
    expect(events.some(e => e.level === 'warn' && e.message?.includes('embedding rank'))).toBe(true);
  });
  it('WARNs and ranks a policy without a vector after the embedded ones', () => {
    const partial = { 'pol-b': { vector: [1, 0] } };
    const r = rankPolicyActionsByEmbedding(reg, 'retraining workers', [1, 0], partial, 2);
    expect(r.policies[0].id).toBe('pol-b');
    expect(r.policies[1].id).toBe('pol-a');
    expect(events.some(e => e.level === 'warn')).toBe(true);
  });
});
