// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: "ai-triad-data" appears as a repository name in site-topic fixtures; it reads no real AI data (t/2803)

// t/2167 (K1): the schema and parser of the site's topic list (t/1951#5).

import { describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { SITE_TOPICS_ERROR_CODES, parseSiteTopicList, parseSiteTopicListResult, siteTopicsById, topicOffers } from './siteTopics.js';

const topic = (id: string, extra: Record<string, unknown> = {}) => ({ id, dataRoot: `/data/${id}`, stateRoot: `/state/${id}`, ...extra });
const list = (extra: Record<string, unknown> = {}) => ({ default: 'ai-policy', topics: [topic('ai-policy'), topic('energy-policy')], ...extra });
const codes = (raw: unknown): string[] => { const r = parseSiteTopicListResult(raw); return r.ok ? [] : r.issues.map((i) => i.code); };

describe('parseSiteTopicList', () => {
  it('reads a list of two topics, from an object or from the setting text', () => {
    const full = { default: 'ai-policy', topics: [topic('ai-policy', { repo: 'AI-Rosetta-Stone/ai-triad-data', branch: 'main', installationId: '12345', anonymousReading: true }), topic('energy-policy')] };
    const r = parseSiteTopicListResult(full);
    expect(r.ok).toBe(true);
    const withDefaults = { ...full, topics: [{ ...full.topics[0], derived: 'required', readers: [], tools: [] }, { ...full.topics[1], anonymousReading: false, derived: 'required', readers: [], tools: [] }] }; // absent anonymousReading, derived, readers and tools are filled in
    expect(parseSiteTopicList(JSON.stringify(full))).toEqual(withDefaults);
    expect(parseSiteTopicList(list()).topics.map((t) => t.id)).toEqual(['ai-policy', 'energy-policy']);
  });

  it('an absent anonymousReading is false, applied by the parser, so no consumer picks its own default (PA p/476#73)', () => {
    expect(parseSiteTopicList(list()).topics.map((t) => t.anonymousReading)).toEqual([false, false]);
    expect(parseSiteTopicList({ default: 'aa1', topics: [topic('aa1', { anonymousReading: true })] }).topics[0].anonymousReading).toBe(true);
  });

  it('an absent derived is required, applied by the parser; optional is kept; anything else is refused (t/2357)', () => {
    expect(parseSiteTopicList(list()).topics.map((t) => t.derived)).toEqual(['required', 'required']);
    expect(parseSiteTopicList({ default: 'aa1', topics: [topic('aa1', { derived: 'optional' }), topic('bb1', { derived: 'required' })] }).topics.map((t) => t.derived)).toEqual(['optional', 'required']);
    expect(codes({ default: 'aa1', topics: [topic('aa1', { embeddings: 'optional' })] }), 'the old name is refused, no alias').toEqual(['site_topics_invalid']);
    for (const bad of ['', 'Optional', 'none', true, false, null, 1]) expect(codes({ default: 'aa1', topics: [topic('aa1', { derived: bad })] }), String(bad)).toEqual(['site_topics_invalid']);
  });

  it.each(['data/x', 'x', './x', 'relative\\path', '~/x', ' /x', 'file:///x', 'C:x', 'C:'])('a root that is not absolute is refused: %s', (r) => {
    expect([...new Set(codes({ default: 'aa1', topics: [topic('aa1', { dataRoot: r })] }))]).toEqual(['site_topics_invalid']);
    expect([...new Set(codes({ default: 'aa1', topics: [topic('aa1', { stateRoot: r })] }))]).toEqual(['site_topics_invalid']);
  });

  it.each(['/x', '/mnt/data/ai', 'C:\\data', 'c:/data', '\\\\server\\share\\x'])('an absolute root is accepted: %s', (r) => {
    expect(parseSiteTopicListResult({ default: 'aa1', topics: [topic('aa1', { dataRoot: r })] }).ok).toBe(true);
  });

  it('is deeply frozen', () => {
    const l = parseSiteTopicList(list());
    expect(Object.isFrozen(l)).toBe(true);
    expect(Object.isFrozen(l.topics)).toBe(true);
    expect(Object.isFrozen(l.topics[0])).toBe(true);
  });

  it('text that is not JSON is site_topics_not_json', () => {
    expect(codes('{ nope')).toEqual(['site_topics_not_json']);
    expect(codes('')).toEqual(['site_topics_not_json']);
  });

  it.each(['{"a":distinctivefragment}', '{ "x": "distinctivefragment", }', 'distinctivefragment'])('the not-JSON message never echoes the bad text (%s)', (bad) => {
    const r = parseSiteTopicListResult(bad);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0].message).not.toContain('distinctivefragment');
    expect(r.issues[0].message).toMatch(/^the topic list is not JSON( \(at position \d+\))?$/);
  });

  it('a syntax error names its position', () => {
    const r = parseSiteTopicListResult('{ nope');
    expect(!r.ok && r.issues[0].message).toBe('the topic list is not JSON (at position 2)');
  });

  it.each<[string, unknown]>([
    ['null', null], ['an array', []], ['a number', 3], ['no topics key', { default: 'ai-policy' }], ['an empty topics list', { default: 'ai-policy', topics: [] }],
    ['51 topics', { default: 'aa1', topics: Array.from({ length: 51 }, (_, i) => topic(`aa${i}`)) }],
    ['a bad default', list({ default: 'AI' })], ['a bad topic id', list({ topics: [topic('AI-policy'), topic('energy-policy')] })],
    ['a reserved topic id', { default: 'api', topics: [topic('api')] }], ['a device-name topic id', { default: 'con', topics: [topic('con')] }],
    ['an id with a trailing line feed', { default: 'ai-policy', topics: [topic('ai-policy\n')] }],
    ['a missing dataRoot', { default: 'ai-policy', topics: [{ id: 'ai-policy', stateRoot: '/s' }] }],
    ['an empty stateRoot', { default: 'ai-policy', topics: [topic('ai-policy', { stateRoot: '' })] }],
    ['a root with a control character', { default: 'ai-policy', topics: [topic('ai-policy', { dataRoot: '/d\u0000x' })] }],
    ['a repo without an owner', { default: 'ai-policy', topics: [topic('ai-policy', { repo: 'ai-triad-data' })] }],
    ['a repo that climbs', { default: 'ai-policy', topics: [topic('ai-policy', { repo: '../data' })] }],
    ['a branch with ..', { default: 'ai-policy', topics: [topic('ai-policy', { branch: 'a/../b' })] }],
    ['a branch ending in .lock', { default: 'ai-policy', topics: [topic('ai-policy', { branch: 'main.lock' })] }],
    ['a branch with an empty segment', { default: 'ai-policy', topics: [topic('ai-policy', { branch: 'a//b' })] }],
    ['a branch ending in a slash', { default: 'ai-policy', topics: [topic('ai-policy', { branch: 'main/' })] }],
    ['an installation id that is not digits', { default: 'ai-policy', topics: [topic('ai-policy', { installationId: '12a' })] }],
    ['an installation id that is a number', { default: 'ai-policy', topics: [topic('ai-policy', { installationId: 12 })] }],
    ['anonymousReading as text', { default: 'ai-policy', topics: [topic('ai-policy', { anonymousReading: 'true' })] }],
  ])('refuses %s', (_name, raw) => { expect(codes(raw)).not.toEqual([]); });

  it.each(['privateKey', 'private_key', 'token', 'secret', 'password', 'apiKey', 'clientSecret', 'somethingElse'])('refuses a topic field named %s: the list holds no secret, and an unknown key is not carried', (key) => {
    expect(codes({ default: 'ai-policy', topics: [topic('ai-policy', { [key]: 'x' })] })).toEqual(['site_topics_invalid']);
  });

  it('refuses an unknown key at the top of the list', () => { expect(codes(list({ extra: 1 }))).toEqual(['site_topics_invalid']); });

  it('a duplicate id is site_topic_id_duplicate, naming the second entry', () => {
    const r = parseSiteTopicListResult({ default: 'ai-policy', topics: [topic('ai-policy'), topic('ai-policy', { dataRoot: '/other', stateRoot: '/other-s' })] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]).toMatchObject({ code: 'site_topic_id_duplicate', path: 'topics[1].id' });
  });

  it('a default that names no entry is site_topic_default_missing', () => {
    const r = parseSiteTopicListResult(list({ default: 'other-topic' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues).toEqual([expect.objectContaining({ code: 'site_topic_default_missing', path: 'default' })]);
  });

  it.each<[string, string, string]>([
    ['the same', '/data/x', '/data/x'], ['the same in another case', '/data/X', '/data/x'], ['the same with a trailing slash', '/data/x/', '/data/x'],
    ['the same with backslashes', 'D:\\data\\x', 'd:/data/x'], ['the same with a doubled separator', '/data//x', '/data/x'],
    ['inside the other', '/data/x/y', '/data/x'], ['around the other', '/data', '/data/x'],
  ])('two topics whose dataRoot is %s are refused (one topic could read the other)', (_name, a, b) => {
    const codesOf = codes({ default: 'aa1', topics: [topic('aa1', { dataRoot: a }), topic('bb1', { dataRoot: b })] });
    expect(codesOf).toEqual(['site_topic_root_overlap']);
  });

  it('the same rule holds for stateRoot, and the paths name the field', () => {
    const r = parseSiteTopicListResult({ default: 'aa1', topics: [topic('aa1', { stateRoot: '/s/x' }), topic('bb1', { stateRoot: '/s/x/y' })] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues).toEqual([expect.objectContaining({ code: 'site_topic_root_overlap', path: 'topics[1].stateRoot' })]);
  });

  it('roots that only share a name prefix are not overlapping (/data/ai and /data/ai-policy)', () => {
    expect(parseSiteTopicListResult({ default: 'aa1', topics: [topic('aa1', { dataRoot: '/data/ai' }), topic('bb1', { dataRoot: '/data/ai-policy' })] }).ok).toBe(true);
  });

  it('a data root that equals, nests in or surrounds ANOTHER topic\'s state root is refused, both ways (B would read what A writes)', () => {
    for (const [aState, bData] of [['/s1', '/s1'], ['/s1', '/s1/sub'], ['/s1/sub', '/s1']]) {
      expect(codes({ default: 'aa1', topics: [topic('aa1', { dataRoot: '/x', stateRoot: aState }), topic('bb1', { dataRoot: bData, stateRoot: '/s2' })] }), `${aState} ${bData}`).toEqual(['site_topic_root_overlap']);
      expect(codes({ default: 'aa1', topics: [topic('aa1', { dataRoot: bData, stateRoot: '/s2' }), topic('bb1', { dataRoot: '/x', stateRoot: aState })] }), `${bData} ${aState}`).toEqual(['site_topic_root_overlap']);
    }
  });

  it('one topic may keep its own dataRoot equal to its own stateRoot (production today), and its own roots may nest', () => {
    expect(parseSiteTopicListResult({ default: 'aa1', topics: [topic('aa1', { dataRoot: '/same', stateRoot: '/same' }), topic('bb1', { dataRoot: '/other', stateRoot: '/other/state' })] }).ok).toBe(true);
  });

  it.each(['/data/x/../y', '/data/./x', '..', '../data', 'data/..', 'D:\\data\\..\\y', '/data/x/..'])('a root with a . or .. segment is refused: %s', (r) => {
    expect([...new Set(codes({ default: 'aa1', topics: [topic('aa1', { dataRoot: r })] }))]).toEqual(['site_topics_invalid']);
    expect([...new Set(codes({ default: 'aa1', topics: [topic('aa1', { stateRoot: r })] }))]).toEqual(['site_topics_invalid']);
  });

  it('a root with dots inside a name is fine (/data/v1.2/x, /data/..hidden)', () => {
    expect(parseSiteTopicListResult({ default: 'aa1', topics: [topic('aa1', { dataRoot: '/data/v1.2/x', stateRoot: '/data/..hidden' })] }).ok).toBe(true);
  });

  it('parseSiteTopicList throws an ActionableError carrying the first code, and names at most 10 problems', () => {
    try { parseSiteTopicList(list({ default: 'nope-nope' }), 'the SITE_TOPICS setting'); expect.unreachable(); } catch (e) {
      expect(e).toBeInstanceOf(ActionableError);
      expect((e as ActionableError).code).toBe('site_topic_default_missing');
      expect((e as ActionableError).location).toBe('the SITE_TOPICS setting');
    }
  });

  it('every code is used by some refusal above', () => {
    expect([...SITE_TOPICS_ERROR_CODES].sort()).toEqual(['site_topic_default_missing', 'site_topic_id_duplicate', 'site_topic_root_overlap', 'site_topics_invalid', 'site_topics_not_json']);
  });
});

describe('readers and tools (t/2589, t/2592)', () => {
  it('an absent readers is [], and an absent tools is [], applied by the parser, so no consumer picks its own default', () => {
    const l = parseSiteTopicList(list());
    expect(l.topics.map((t) => t.readers)).toEqual([[], []]);
    expect(l.topics.map((t) => t.tools)).toEqual([[], []]);
  });

  it('a reader entry is trimmed and case-folded by the parser', () => {
    const l = parseSiteTopicList({ default: 'aa1', topics: [topic('aa1', { readers: [' GitHub:123 ', 'AAD:ABC123-DEF456', 'google:99'] })] });
    expect(l.topics[0].readers).toEqual(['github:123', 'aad:abc123-def456', 'google:99']);
  });

  it('a reader that is not idp-qualified is refused, and so is a readers that is not an array of strings', () => {
    for (const bad of ['bare-name', 'github:', 'aad:nodouble', 'okta:x', 'github:1 2', '']) expect(codes({ default: 'aa1', topics: [topic('aa1', { readers: [bad] })] }), bad).toEqual(['site_topics_invalid']);
    for (const bad of ['x', 3, null, [1], [{ id: 'github:1' }], [null]]) expect(codes({ default: 'aa1', topics: [topic('aa1', { readers: bad })] }), String(bad)).toEqual(['site_topics_invalid']);
  });

  it('a readers list of more than 64 entries is refused, 64 accepted', () => {
    const many = (n: number) => ({ default: 'aa1', topics: [topic('aa1', { readers: Array.from({ length: n }, (_, i) => `github:${i}`) })] });
    expect(parseSiteTopicListResult(many(64)).ok).toBe(true);
    expect(codes(many(65))).toEqual(['site_topics_invalid']);
  });

  it('a reader id over the 128-character bound is refused, and a junk-prefixed one is refused (Quality, p/40#257)', () => {
    expect(parseSiteTopicListResult({ default: 'aa1', topics: [topic('aa1', { readers: [`github:${'a'.repeat(128)}`] })] }).ok).toBe(true);
    expect(codes({ default: 'aa1', topics: [topic('aa1', { readers: [`github:${'a'.repeat(129)}`] })] })).toEqual(['site_topics_invalid']);
    expect(codes({ default: 'aa1', topics: [topic('aa1', { readers: ['xgithub:12'] })] })).toEqual(['site_topics_invalid']);
  });

  it('tools: the word all, or a list of tool ids; an unknown id, a duplicate and any other text are refused', () => {
    expect(parseSiteTopicList({ default: 'aa1', topics: [topic('aa1', { tools: 'all' })] }).topics[0].tools).toBe('all');
    expect(parseSiteTopicList({ default: 'aa1', topics: [topic('aa1', { tools: ['debate', 'vocabulary'] })] }).topics[0].tools).toEqual(['debate', 'vocabulary']);
    expect(codes({ default: 'aa1', topics: [topic('aa1', { tools: ['not-a-tool'] })] })).toEqual(['site_topics_invalid']);
    expect(codes({ default: 'aa1', topics: [topic('aa1', { tools: ['debate', 'debate'] })] })).toEqual(['site_topics_invalid']);
    for (const bad of ['ALL', 'reading', 'all debate', ['reading'], '']) expect(codes({ default: 'aa1', topics: [topic('aa1', { tools: bad })] }), String(bad)).toEqual(['site_topics_invalid']);
  });

  it('the four pilot ids are tool ids, and topicOffers asks the same question the same way', () => {
    expect(parseSiteTopicList({ default: 'aa1', topics: [topic('aa1', { tools: ['edge_browser', 'policy_dashboard', 'vocabulary', 'lineage'] })] }).topics[0].tools).toEqual(['edge_browser', 'policy_dashboard', 'vocabulary', 'lineage']);
    expect(topicOffers({ tools: 'all' }, 'anything')).toBe(true);
    expect(topicOffers({ tools: ['debate'] }, 'debate')).toBe(true);
    expect(topicOffers({ tools: ['debate'] }, 'chat')).toBe(false);
    expect(topicOffers({ tools: [] }, 'debate')).toBe(false);
  });
});

describe('siteTopicsById', () => {
  it('is a Map, so an id such as "constructor" cannot reach an inherited member', () => {
    const m = siteTopicsById(parseSiteTopicList(list()));
    expect(m).toBeInstanceOf(Map);
    expect(m.get('ai-policy')?.id).toBe('ai-policy');
    expect(m.get('constructor')).toBeUndefined();
    expect(m.get('__proto__')).toBeUndefined();
    expect(m.size).toBe(2);
  });
});

describe('boundaries and refusals pinned for Quality (p/40#223)', () => {
  const one = (extra: Record<string, unknown>) => ({ default: 'aa1', topics: [topic('aa1', extra)] });
  const ok = (raw: unknown) => parseSiteTopicListResult(raw).ok;

  it('an empty topic list is refused as a schema error (not as a missing default)', () => {
    expect(codes({ default: 'aa1', topics: [] })).toEqual(['site_topics_invalid']);
  });

  it('50 topics are accepted and 51 refused', () => {
    const many = (n: number) => ({ default: 'aa0', topics: Array.from({ length: n }, (_, i) => topic(`aa${i}`)) });
    expect(ok(many(50))).toBe(true);
    expect(codes(many(51))).toEqual(['site_topics_invalid']);
  });

  it('a root of 500 characters is accepted, 501 refused, and an empty root is refused, for both roots', () => {
    for (const field of ['dataRoot', 'stateRoot']) {
      expect(ok(one({ [field]: `/${'a'.repeat(499)}` })), field).toBe(true);
      expect(codes(one({ [field]: `/${'a'.repeat(500)}` })), field).toEqual(['site_topics_invalid']);
      expect(codes(one({ [field]: '' })).length, field).toBeGreaterThan(0);
    }
  });

  it.each(['owner/..', 'owner/.', '../x', './x', '.hidden/x', 'owner/', '/name', 'owner/na me', 'a/b/c', 'owner'])('the repo %s is refused', (repo) => {
    expect(codes(one({ repo }))).toEqual(['site_topics_invalid']);
  });

  it('a repo owner of 100 characters and a name of 100 are accepted; 101 of either is refused', () => {
    expect(ok(one({ repo: `${'o'.repeat(100)}/${'n'.repeat(100)}` }))).toBe(true);
    expect(codes(one({ repo: `${'o'.repeat(101)}/name` }))).toEqual(['site_topics_invalid']);
    expect(codes(one({ repo: `owner/${'n'.repeat(101)}` }))).toEqual(['site_topics_invalid']);
    expect(ok(one({ repo: 'owner/name.with.dots_and-dash' }))).toBe(true);
  });

  it('a branch of 200 characters is accepted, 201 refused', () => {
    expect(ok(one({ branch: 'b'.repeat(200) }))).toBe(true);
    expect(codes(one({ branch: 'b'.repeat(201) }))).toEqual(['site_topics_invalid']);
    expect(ok(one({ branch: 'release/v1.2-x_y' }))).toBe(true);
  });

  it('an installation id of 20 digits is accepted, 21 refused, and an empty one refused', () => {
    expect(ok(one({ installationId: '1'.repeat(20) }))).toBe(true);
    expect(codes(one({ installationId: '1'.repeat(21) }))).toEqual(['site_topics_invalid']);
    expect(codes(one({ installationId: '' }))).toEqual(['site_topics_invalid']);
  });

  it('the thrown problem names at most 10 issues and ends with an ellipsis only when there are more', () => {
    const bad = (n: number) => ({ default: 'aa0', topics: Array.from({ length: n }, (_, i) => topic(`aa${i}`, { branch: '..' })) });
    const problem = (n: number): string => { try { parseSiteTopicList(bad(n)); } catch (e) { return (e as ActionableError).problem; } return ''; };
    const p10 = problem(10); const p11 = problem(11);
    expect(p10).toMatch(/^10 problem\(s\): /);
    expect(p10.match(/topics\[/g)).toHaveLength(10);
    expect(p10).not.toContain('…');
    expect(p11).toMatch(/^11 problem\(s\): /);
    expect(p11.match(/topics\[/g)).toHaveLength(10);
    expect(p11.endsWith('; …')).toBe(true);
  });
});
