import { describe, it, expect } from 'vitest';
import { parseEntityRef, parseEntityRefIn, isEntityRefKind } from './types.js';
import type { EntityDetail } from './types.js';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, parseTopicManifest } from '../topic/browser.js';
import type { TopicContext } from '../topic/browser.js';

function nonAiContext(): TopicContext {
  const prefixes = ['bld', 'stw', 'wit'] as const;
  if (BUILTIN_AI_MANIFEST.camps.length !== prefixes.length) throw new Error('unexpected built-in camp count');
  const manifest = parseTopicManifest({
    ...BUILTIN_AI_MANIFEST,
    compat: undefined, // the AI compat entry names the AI camp keys, which this manifest replaces
    topic: { ...BUILTIN_AI_MANIFEST.topic, id: 'tidal-energy' },
    camps: BUILTIN_AI_MANIFEST.camps.map((camp, index) => {
      const prefix = prefixes[index];
      if (!prefix) throw new Error('missing fixture camp prefix');
      return { ...camp, key: 'fixture_camp_' + index, prefix };
    }),
  }, 'entity-ref-fixture');
  return createTopicContext(manifest, { packRoot: '<fixture>' });
}

describe('parseEntityRef', () => {
  it('classifies each kind by its prefix/shape', () => {
    expect(parseEntityRef('acc-desires-001')).toEqual({ kind: 'node', id: 'acc-desires-001' });
    expect(parseEntityRef('saf-beliefs-012')).toEqual({ kind: 'node', id: 'saf-beliefs-012' });
    expect(parseEntityRef('skp-intentions-100')).toEqual({ kind: 'node', id: 'skp-intentions-100' });
    expect(parseEntityRef('sit-001')).toEqual({ kind: 'situation', id: 'sit-001' });
    expect(parseEntityRef('cc-042')).toEqual({ kind: 'situation', id: 'cc-042' });
    expect(parseEntityRef('pol-006')).toEqual({ kind: 'policy', id: 'pol-006' });
    expect(parseEntityRef('ent-123')).toEqual({ kind: 'entity', id: 'ent-123' });
    expect(parseEntityRef('org-001')).toEqual({ kind: 'organization', id: 'org-001' });
    expect(parseEntityRef('term:compute-governance')).toEqual({ kind: 'term', id: 'term:compute-governance' });
  });

  it('returns null on unrecognized/ambiguous tokens — never guesses (refusal discipline)', () => {
    expect(parseEntityRef('')).toBeNull();
    expect(parseEntityRef('random-string')).toBeNull();
    expect(parseEntityRef('acc-foo-001')).toBeNull();        // wrong category word
    expect(parseEntityRef('acc-desires')).toBeNull();        // missing NNN
    expect(parseEntityRef('xyz-beliefs-001')).toBeNull();    // wrong pov
    expect(parseEntityRef('compute-governance')).toBeNull(); // bare slug, no term: prefix
  });

  it.each([
    { raw: 'acc-beliefs-12345', expected: { kind: 'node', id: 'acc-beliefs-12345' } },
    { raw: 'sit-001', expected: { kind: 'situation', id: 'sit-001' } },
    { raw: 'pol-006', expected: { kind: 'policy', id: 'pol-006' } },
    { raw: 'ent-123', expected: { kind: 'entity', id: 'ent-123' } },
    { raw: 'org-001', expected: { kind: 'organization', id: 'org-001' } },
    { raw: 'term:research', expected: { kind: 'term', id: 'term:research' } },
    { raw: 'xyz-beliefs-001', expected: null },
    { raw: 'acc-foo-001', expected: null },
    { raw: 'acc-desires', expected: null },
    { raw: 'xacc-beliefs-001z', expected: null },
    { raw: 'x-acc-beliefs-001', expected: null },
  ])('preserves built-in parsing for $raw', ({ raw, expected }) => {
    expect(parseEntityRef(raw)).toEqual(expected);
    expect(parseEntityRefIn(BUILTIN_AI_CONTEXT, raw)).toEqual(expected);
  });
});

describe('parseEntityRefIn', () => {
  const ctx = nonAiContext();

  it('recognises its own camp prefix without borrowing built-in camps or the three-digit pattern', () => {
    expect(parseEntityRefIn(ctx, 'bld-beliefs-12345')).toEqual({ kind: 'node', id: 'bld-beliefs-12345' });
    expect(ctx.nodeIdPattern.test('bld-beliefs-12345')).toBe(false);
    expect(parseEntityRefIn(ctx, 'acc-beliefs-001')).toBeNull();
    expect(parseEntityRefIn(ctx, 'xyz-beliefs-001')).toBeNull();
  });

  it.each([
    { raw: 'sit-001', expected: { kind: 'situation', id: 'sit-001' } },
    { raw: 'cc-042', expected: { kind: 'situation', id: 'cc-042' } },
    { raw: 'pol-006', expected: { kind: 'policy', id: 'pol-006' } },
    { raw: 'ent-123', expected: { kind: 'entity', id: 'ent-123' } },
    { raw: 'org-001', expected: { kind: 'organization', id: 'org-001' } },
    { raw: 'term:research', expected: { kind: 'term', id: 'term:research' } },
  ])('keeps reserved prefix behavior for $raw', ({ raw, expected }) => {
    expect(parseEntityRefIn(ctx, raw)).toEqual(expected);
  });
});

describe('isEntityRefKind', () => {
  it('accepts the six kinds and rejects others', () => {
    for (const k of ['node', 'situation', 'policy', 'entity', 'organization', 'term']) {
      expect(isEntityRefKind(k)).toBe(true);
    }
    expect(isEntityRefKind('vocab')).toBe(false);
    expect(isEntityRefKind('')).toBe(false);
  });
});

describe('EntityDetail (result union)', () => {
  it('discriminates on kind; not_found carries no record', () => {
    const found = {
      kind: 'organization',
      ref: { kind: 'organization', id: 'org-001' },
      record: { id: 'org-001' },
    } as unknown as EntityDetail;
    const miss: EntityDetail = { kind: 'not_found', ref: { kind: 'entity', id: 'ent-999' } };

    const label = (d: EntityDetail): string => (d.kind === 'not_found' ? 'none' : d.kind);

    expect(label(found)).toBe('organization');
    expect(label(miss)).toBe('none');
    expect('record' in miss).toBe(false); // designed miss: absent, not null
  });
});
