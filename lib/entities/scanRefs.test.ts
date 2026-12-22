import { describe, it, expect } from 'vitest';
import { scanRefs, scanRefsIn } from './scanRefs.js';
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

const kinds = (t: string) => scanRefs(t).map(s => s.ref.kind);
const raws = (t: string) => scanRefs(t).map(s => s.raw);

describe('scanRefs — kind detection', () => {
  it('detects all six kinds', () => {
    const text = 'see acc-beliefs-001 and sit-002 (legacy cc-042), pol-001, ent-123, org-openai, term:compute-governance.';
    expect(kinds(text)).toEqual(['node', 'situation', 'situation', 'policy', 'entity', 'organization', 'term']);
  });

  it('returns accurate start/end/raw offsets', () => {
    const text = 'ref pol-006 here';
    const spans = scanRefs(text);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ raw: 'pol-006', start: 4, end: 11 });
    expect(text.slice(spans[0].start, spans[0].end)).toBe('pol-006');
    expect(spans[0].ref).toEqual({ kind: 'policy', id: 'pol-006' });
  });

  it('accepts term slugs with interior hyphens', () => {
    expect(raws('topic term:labor-policy-2026 x')).toEqual(['term:labor-policy-2026']);
  });

  it('preserves the built-in candidate set and token boundaries', () => {
    const text = 'acc-beliefs-001 sit-001 pol-006 ent-123 org-openai term:research xyz-beliefs-001 xyz-foo-001 acc-beliefs xacc-beliefs-001z';
    expect(raws(text)).toEqual(['acc-beliefs-001', 'sit-001', 'pol-006', 'ent-123', 'org-openai', 'term:research']);
  });

  it('preserves reserved-prefix IDs containing BDI category words as full spans', () => {
    const text = 'org-beliefs-2024-foundation pol-beliefs-001-extra ent-desires-7-b';
    const expected = [
      { ref: { kind: 'organization', id: 'org-beliefs-2024-foundation' }, start: 0, end: 27, raw: 'org-beliefs-2024-foundation' },
      { ref: { kind: 'policy', id: 'pol-beliefs-001-extra' }, start: 28, end: 49, raw: 'pol-beliefs-001-extra' },
      { ref: { kind: 'entity', id: 'ent-desires-7-b' }, start: 50, end: 65, raw: 'ent-desires-7-b' },
    ];
    expect(scanRefsIn(BUILTIN_AI_CONTEXT, text)).toEqual(expected);
    expect(scanRefs(text)).toEqual(expected);
  });

  it('uses the supplied topic camps and preserves reserved references', () => {
    const ctx = nonAiContext();
    const text = 'bld-beliefs-12345 acc-beliefs-001 sit-001 cc-042 pol-001 ent-123 org-openai term:topic xyz-beliefs-001 xbld-desires-001z';
    expect(scanRefsIn(ctx, text).map((span) => span.raw)).toEqual([
      'bld-beliefs-12345', 'sit-001', 'cc-042', 'pol-001', 'ent-123', 'org-openai', 'term:topic',
    ]);
  });
});

describe('scanRefs — refusal (never emit a non-parsing token)', () => {
  it('drops invalid node category / pov', () => {
    expect(scanRefs('acc-foo-001 xyz-beliefs-001')).toEqual([]);
  });
  it('drops bare prefixes and random words', () => {
    expect(scanRefs('pol sit the org discussed term:')).toEqual([]);
  });
});

describe('scanRefs — token boundaries', () => {
  it('does not match a ref embedded in a larger alphanumeric run', () => {
    expect(scanRefs('xpol-001 foopol-002 sit-003abcZ')).toEqual([]); // preceded/followed by alnum
  });
  it('matches refs bounded by punctuation/whitespace', () => {
    expect(raws('(sit-001),pol-002.')).toEqual(['sit-001', 'pol-002']);
  });
});

describe('scanRefs — adjacency & ordering', () => {
  it('emits adjacent tokens as separate, non-overlapping, left-to-right spans', () => {
    const text = 'acc-desires-005 sit-009';
    const spans = scanRefs(text);
    expect(spans.map(s => s.raw)).toEqual(['acc-desires-005', 'sit-009']);
    expect(spans[0].end).toBeLessThanOrEqual(spans[1].start); // non-overlapping
  });
  it('handles comma-adjacent tokens', () => {
    expect(raws('pol-001,pol-002')).toEqual(['pol-001', 'pol-002']);
  });
  it('returns [] for empty / ref-free text', () => {
    expect(scanRefs('')).toEqual([]);
    expect(scanRefs('a plain sentence with no ids')).toEqual([]);
  });
});
