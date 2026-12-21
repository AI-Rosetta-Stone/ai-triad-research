// @vitest-environment node

// t/2617 (t/2615 step 1; Security's field list, t/2615#8): the public `metadata.my_claims` is `{ claim }[]` and nothing else. The contract test feeds a claim object with
// every stored sub-field and invented extras and asserts the output is exactly `{ claim }`, so a new sub-field cannot be published unclassified. The end-to-end test
// reads a stored debate through loadCommunityItem (the path the public route serves).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const norm = (p: string) => p.split('\\').join('/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(norm(p)) ?? null),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    listDirectory: vi.fn(async () => []),
  }),
  assertSafeId: (id: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe id: ${id}`); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { projectMyClaims, narrowTranscriptMetadata, MY_CLAIMS_MAX, MY_CLAIM_MAX_CHARS } from '../community/argumentNetworkProjection.js';
import { loadCommunityItem } from '../community/community.js';
import { aiTopic } from './communityTopics.js';

/** Every sub-field a stored claim can carry, and whether a public reader sees it. A new engine sub-field is added to `STORED_CLAIM` below and fails the test until classified. */
const CLAIM_FIELDS: Record<string, 'public' | 'never-public'> = { claim: 'public', targets: 'never-public', steelman_of: 'never-public', relationship: 'never-public' };
const STORED_CLAIM = { claim: 'Open models shift the burden to deployers.', targets: ['AN-3', 'D-12'], steelman_of: 'safetyist', relationship: 'explains' };

describe('projectMyClaims (Security t/2615#8)', () => {
  it('every stored claim sub-field is classified, and exactly the public ones are published', () => {
    expect(Object.keys(STORED_CLAIM).sort()).toEqual(Object.keys(CLAIM_FIELDS).sort());
    const [out] = projectMyClaims([STORED_CLAIM])!;
    expect(Object.keys(out)).toEqual(Object.keys(CLAIM_FIELDS).filter(k => CLAIM_FIELDS[k] === 'public'));
  });

  it('a claim with extra keys comes out as exactly { claim }, a fresh object', () => {
    const stored = { ...STORED_CLAIM, provider_model: 'PRIVATE_MODEL', submitted_by: 'PRIVATE_USER', __proto__: { polluted: true } };
    const out = projectMyClaims([stored])!;
    expect(out).toEqual([{ claim: STORED_CLAIM.claim }]);
    expect(out[0]).not.toBe(stored);
    expect(JSON.stringify(out)).not.toMatch(/PRIVATE_|AN-3|D-12|safetyist|explains|polluted/);
  });

  it('a non-array is omitted; an entry without a string claim, a non-object, a blank claim are dropped, not coerced', () => {
    for (const bad of [undefined, null, 'text', 5, {}, { claim: 'x' }]) expect(projectMyClaims(bad)).toBeUndefined();
    expect(projectMyClaims([null, 'x', 7, [], { claim: 5 }, { claim: '   ' }, { targets: ['AN-1'] }, { claim: ['a'] }])).toBeUndefined();
    expect(projectMyClaims([null, { claim: 'kept' }, { claim: 5 }])).toEqual([{ claim: 'kept' }]);
  });

  it('whitespace is collapsed and an over-length claim is cut', () => {
    expect(projectMyClaims([{ claim: '  a \n  b\t c ' }])).toEqual([{ claim: 'a b c' }]);
    expect(projectMyClaims([{ claim: 'x'.repeat(MY_CLAIM_MAX_CHARS + 400) }])![0].claim).toHaveLength(MY_CLAIM_MAX_CHARS);
  });

  it('a cut never ends on half of a surrogate pair (an emoji straddling the limit)', () => {
    const emoji = '\u{1F600}'; // two UTF-16 units
    const straddle = 'x'.repeat(MY_CLAIM_MAX_CHARS - 1) + emoji + 'tail';
    const [out] = projectMyClaims([{ claim: straddle }])!;
    expect(out.claim).toBe('x'.repeat(MY_CLAIM_MAX_CHARS - 1)); // the half pair is dropped
    expect(out.claim.length).toBeLessThanOrEqual(MY_CLAIM_MAX_CHARS);
    expect(out.claim.isWellFormed()).toBe(true);
    const fits = 'x'.repeat(MY_CLAIM_MAX_CHARS - 2) + emoji;
    expect(projectMyClaims([{ claim: fits }])![0].claim).toBe(fits); // a pair that fits whole is kept
  });

  it('at most MY_CLAIMS_MAX claims are kept, the first ones', () => {
    const many = Array.from({ length: MY_CLAIMS_MAX + 8 }, (_, i) => ({ claim: `c${i}` }));
    const out = projectMyClaims(many)!;
    expect(out).toHaveLength(MY_CLAIMS_MAX);
    expect(out[0].claim).toBe('c0');
    expect(out[MY_CLAIMS_MAX - 1].claim).toBe(`c${MY_CLAIMS_MAX - 1}`);
  });
});

describe('the published limits are pinned (Quality, #7928)', () => {
  it('MY_CLAIMS_MAX is 20 and MY_CLAIM_MAX_CHARS is 600: a change is a decision, not an accident', () => {
    expect(MY_CLAIMS_MAX).toBe(20); // Comp-Linguist measured 17 on one statement (p/181#3)
    expect(MY_CLAIM_MAX_CHARS).toBe(600); // Security's field list, t/2615#8
  });
});

describe('projectMyClaims at its limits (Quality p/17#387)', () => {
  const claims = (n: number) => Array.from({ length: n }, (_, i) => ({ claim: `c${i}` }));

  it('the cap: exactly MY_CLAIMS_MAX claims are all kept, the next one is dropped', () => {
    expect(projectMyClaims(claims(MY_CLAIMS_MAX))).toHaveLength(MY_CLAIMS_MAX);
    const out = projectMyClaims(claims(MY_CLAIMS_MAX + 1))!;
    expect(out).toHaveLength(MY_CLAIMS_MAX);
    expect(out.map(c => c.claim)).not.toContain(`c${MY_CLAIMS_MAX}`);
  });

  it('the cap counts kept claims, not input entries: bad entries before the limit do not use it up', () => {
    const input = [null, { claim: 5 }, { claim: '   ' }, 'x', ...claims(MY_CLAIMS_MAX + 3)];
    const out = projectMyClaims(input)!;
    expect(out).toHaveLength(MY_CLAIMS_MAX);
    expect(out[0].claim).toBe('c0');
  });

  it('the cut: a claim of exactly MY_CLAIM_MAX_CHARS is kept whole, one more is cut', () => {
    const whole = 'a'.repeat(MY_CLAIM_MAX_CHARS);
    expect(projectMyClaims([{ claim: whole }])![0].claim).toBe(whole);
    expect(projectMyClaims([{ claim: whole + 'b' }])![0].claim).toBe(whole);
  });

  it('the cut counts the collapsed, trimmed text: leading and inner extra whitespace does not use the limit up', () => {
    const collapsed = 'a'.repeat(MY_CLAIM_MAX_CHARS - 2) + ' z'; // exactly MY_CLAIM_MAX_CHARS once collapsed
    const spaced = '   ' + 'a'.repeat(MY_CLAIM_MAX_CHARS - 2) + '  \n  ' + 'z' + '   ';
    expect(projectMyClaims([{ claim: spaced }])![0].claim).toBe(collapsed); // the last word survives: the whitespace was collapsed before the cut
  });

  it('the re-trim: a cut that lands after a space does not leave the space', () => {
    const claim = 'a'.repeat(MY_CLAIM_MAX_CHARS - 1) + ' tail';
    expect(projectMyClaims([{ claim }])![0].claim).toBe('a'.repeat(MY_CLAIM_MAX_CHARS - 1));
  });

  it('the re-trim after the surrogate edge: dropping half a pair that follows a space leaves no space either', () => {
    const emoji = '\u{1F600}';
    const claim = 'a'.repeat(MY_CLAIM_MAX_CHARS - 2) + ' ' + emoji + 'tail'; // the pair starts at the last allowed unit
    const out = projectMyClaims([{ claim }])![0].claim;
    expect(out).toBe('a'.repeat(MY_CLAIM_MAX_CHARS - 2));
    expect(out.isWellFormed()).toBe(true);
  });

  it('the array guard: only a real array is read; array-likes and other containers give nothing', () => {
    expect(projectMyClaims({ length: 1, 0: { claim: 'x' } })).toBeUndefined();
    expect(projectMyClaims(new Set([{ claim: 'x' }]))).toBeUndefined();
    expect(projectMyClaims(new Map([['a', { claim: 'x' }]]))).toBeUndefined();
    expect(projectMyClaims('claim')).toBeUndefined();
    expect(projectMyClaims(new Uint8Array(2))).toBeUndefined();
    expect(projectMyClaims([])).toBeUndefined();
  });

  it('an entry that is an array or a function is not a claim object', () => {
    expect(projectMyClaims([[{ claim: 'x' }], () => ({ claim: 'x' })])).toBeUndefined();
  });
});

describe('narrowTranscriptMetadata keeps my_claims through its own projection', () => {
  it('my_claims is projected, key_assumptions and unknown keys still dropped', () => {
    const out = narrowTranscriptMetadata({ my_claims: [STORED_CLAIM], key_assumptions: ['PRIVATE_ASSUMPTION'], moderator_trace: 'PRIVATE_TRACE', turn_symbols: [1] })!;
    expect(out).toEqual({ turn_symbols: [1], my_claims: [{ claim: STORED_CLAIM.claim }] });
  });

  it('a my_claims value with no usable claim leaves no key', () => {
    expect(narrowTranscriptMetadata({ my_claims: [{ claim: 5 }] })).not.toHaveProperty('my_claims');
  });
});

describe('a stored debate read through loadCommunityItem (what the public route serves)', () => {
  beforeEach(() => { files.clear(); });

  it('serves each statement\'s claims as { claim }[] and nothing private from them', async () => {
    files.set('/data/community/debates/debate-d1.json', JSON.stringify({
      id: 'd1', title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', topic: { original: 'Q', final: 'Q' },
      transcript: [{ id: 'e1', timestamp: 't', type: 'opening', speaker: 'skeptic', content: 'Hi there. Second sentence.', taxonomy_refs: [],
        metadata: { my_claims: [STORED_CLAIM, { ...STORED_CLAIM, claim: 'Second claim.', provider_model: 'PRIVATE_MODEL' }], key_assumptions: ['PRIVATE_ASSUMPTION'] } }],
      community_metadata: { submitted_by_display: 'Contributor-abcd1234', approved_at: 'x', original_id: 'private-uuid' },
    }));
    const item = await loadCommunityItem('debates', 'd1', aiTopic) as { transcript: { metadata: Record<string, unknown> }[] };
    expect(item.transcript[0].metadata.my_claims).toEqual([{ claim: STORED_CLAIM.claim }, { claim: 'Second claim.' }]);
    expect(JSON.stringify(item)).not.toMatch(/PRIVATE_|AN-3|steelman_of|safetyist|private-uuid/);
  });
});
