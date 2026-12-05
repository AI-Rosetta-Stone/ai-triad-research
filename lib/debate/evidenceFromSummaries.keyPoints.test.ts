import { describe, it, expect } from 'vitest';
import { retrieveSourceEvidence, selectKeyPoints, rankAndDedupKeyPoints } from './evidenceFromSummaries.js';
import type { SourceKeyPoint, SourceEvidenceIndex } from './evidenceFromSummaries.js';

// t/1247: key-point retrieval spreads across documents and stances inside a tier, stays stable
// across index rebuilds, and never lets spread outrank own perspective or a real quote.
const kp = (doc_id: string, point: string, o: Partial<SourceKeyPoint> = {}): SourceKeyPoint =>
  ({ doc_id, point, pov: 'accelerationist', stance: 'supports', verbatim: 'q', ...o });

const pick = (cands: SourceKeyPoint[], pov = 'accelerationist', max = 2) =>
  selectKeyPoints(rankAndDedupKeyPoints(cands, pov), pov, max);

describe('selectKeyPoints', () => {
  it('spreads across documents instead of offering two from one', () => {
    const out = pick([kp('a', 'a one'), kp('a', 'a two'), kp('b', 'b one')]);
    expect(out.map(k => k.doc_id).sort()).toEqual(['a', 'b']);
  });

  it('keeps the top-ranked item as the first pick', () => {
    const out = pick([kp('b', 'b one'), kp('a', 'a one'), kp('a', 'a two')]);
    expect(out[0]).toMatchObject({ doc_id: 'a', point: 'a one' });
  });

  it('own perspective stays ahead of other perspectives even when another document would add spread', () => {
    const out = pick([
      kp('a', 'own one'), kp('a', 'own two'),
      kp('b', 'other', { pov: 'safetyist' }),
    ]);
    expect(out.map(k => k.point).sort()).toEqual(['own one', 'own two']);
  });

  it('a quoted item beats an unquoted one from a new document', () => {
    const out = pick([
      kp('a', 'quoted one'), kp('a', 'quoted two'),
      kp('b', 'no quote', { verbatim: undefined }),
    ]);
    expect(out.map(k => k.point).sort()).toEqual(['quoted one', 'quoted two']);
  });

  it('an empty-array or blank verbatim counts as no quote', () => {
    const empty = kp('a', 'empty array', { verbatim: [] as unknown as string });
    const blank = kp('b', 'blank', { verbatim: '   ' });
    const real = kp('c', 'real quote');
    const out = pick([empty, blank, real], 'accelerationist', 1);
    expect(out[0].point).toBe('real quote');
  });

  it('a multi-span quote counts as a quote', () => {
    const multi = kp('a', 'multi', { verbatim: ['x', 'y'] as unknown as string });
    const none = kp('b', 'none', { verbatim: undefined });
    expect(pick([none, multi], 'accelerationist', 1)[0].point).toBe('multi');
  });

  it('inside one document prefers a new stance, then the stable order', () => {
    const out = pick([
      kp('a', 'b supports', { stance: 'supports' }),
      kp('a', 'a supports', { stance: 'supports' }),
      kp('a', 'c opposes', { stance: 'opposes' }),
    ]);
    expect(out.map(k => k.point)).toEqual(['a supports', 'c opposes']);
  });

  it('falls through to the next tier when the best tier is short', () => {
    const out = pick([kp('a', 'own'), kp('b', 'other', { pov: 'safetyist' })]);
    expect(out.map(k => k.point)).toEqual(['own', 'other']);
  });

  it('gives the same two picks for the same pool in any order', () => {
    const pool = [
      kp('a', 'a one'), kp('a', 'a two', { stance: 'opposes' }), kp('b', 'b one'),
      kp('b', 'b two', { stance: 'opposes' }), kp('c', 'c one', { verbatim: undefined }),
      kp('d', 'd one', { pov: 'skeptic' }),
    ];
    const base = pick(pool).map(k => `${k.doc_id}:${k.point}`);
    for (let seed = 1; seed <= 20; seed++) {
      const shuffled = [...pool].sort((x, y) => ((x.point.charCodeAt(0) * seed) % 7) - ((y.point.charCodeAt(0) * seed) % 7) || (seed % 2 ? 1 : -1));
      expect(pick(shuffled).map(k => `${k.doc_id}:${k.point}`)).toEqual(base);
    }
    expect(pick([...pool].reverse()).map(k => `${k.doc_id}:${k.point}`)).toEqual(base);
  });

  it('still deduplicates on the first 80 lowercase characters', () => {
    const long = 'x'.repeat(80);
    const out = pick([kp('a', long + ' one'), kp('b', long.toUpperCase() + ' two')]);
    expect(out).toHaveLength(1);
  });
});

describe('retrieveSourceEvidence key points', () => {
  it('offers key points from two documents when the node holds several', () => {
    const index: SourceEvidenceIndex = {
      'acc-beliefs-001': { facts: [], keyPoints: [kp('a', 'a one'), kp('a', 'a two'), kp('b', 'b one')] },
    };
    const brief = retrieveSourceEvidence(['acc-beliefs-001'], 'accelerationist', index);
    expect(new Set(brief.keyPoints.map(k => k.doc_id)).size).toBe(2);
  });
});

describe('opposed items (CL, t/1247)', () => {
  it('are left out of the spread while other items exist, even from a new document', () => {
    const out = pick([
      kp('a', 'aligned one', { stance: 'aligned' }), kp('a', 'neutral one', { stance: 'neutral' }),
      kp('b', 'opposed one', { stance: 'opposed' }),
    ]);
    expect(out.map(k => k.point).sort()).toEqual(['aligned one', 'neutral one']);
  });
  it('strongly_opposed is treated the same', () => {
    const out = pick([kp('a', 'aligned one', { stance: 'aligned' }), kp('b', 'strong', { stance: 'strongly_opposed' }), kp('c', 'ok', { stance: 'neutral' })]);
    expect(out.map(k => k.point).sort()).toEqual(['aligned one', 'ok']);
  });
  it('are offered when nothing else exists', () => {
    const out = pick([kp('a', 'aligned one', { stance: 'aligned' }), kp('b', 'opposed one', { stance: 'opposed' })]);
    expect(out.map(k => k.point)).toEqual(['aligned one', 'opposed one']);
  });
  it('an opposed own-perspective quote does not beat a non-opposed item of another perspective', () => {
    const out = pick([kp('a', 'own opposed', { stance: 'opposed' }), kp('b', 'other aligned', { pov: 'safetyist', stance: 'aligned' })], 'accelerationist', 1);
    expect(out[0].point).toBe('other aligned');
  });
});

describe('pins from Quality (t/1247)', () => {
  const keys = (cands: SourceKeyPoint[], max = 2) => pick(cands, 'accelerationist', max).map(k => `${k.doc_id}:${k.point}`);

  it('an unquoted own-perspective point outranks a quoted other-perspective one', () => {
    const own = kp('a', 'own no quote', { verbatim: undefined });
    const other = kp('b', 'other quoted', { pov: 'safetyist' });
    expect(keys([other, own], 1)).toEqual(['a:own no quote']);
  });

  it('an array of blank strings counts as no quote', () => {
    const blankArr = kp('a', 'blank array', { verbatim: [''] as unknown as string });
    const real = kp('b', 'real quote');
    expect(keys([blankArr, real], 1)).toEqual(['b:real quote']);
  });

  it('ties inside a tier break by doc_id, then by the point text, in any input order', () => {
    const docTie = [kp('b', 'same'), kp('a', 'same but longer')];
    expect(keys(docTie, 1)).toEqual(['a:same but longer']);
    expect(keys([...docTie].reverse(), 1)).toEqual(['a:same but longer']);
    const pointTie = [kp('a', 'zeta item'), kp('a', 'alpha item'), kp('a', 'mid item')];
    expect(keys(pointTie, 1)).toEqual(['a:alpha item']);
    expect(keys([...pointTie].reverse(), 1)).toEqual(['a:alpha item']);
  });

  it('the second pick prefers a new document AND a new stance over a new document alone', () => {
    const out = keys([
      kp('a', 'first', { stance: 'aligned' }),
      kp('b', 'new doc same stance', { stance: 'aligned' }),
      kp('c', 'new doc new stance', { stance: 'neutral' }),
    ]);
    expect(out).toEqual(['a:first', 'c:new doc new stance']);
  });

  it('dedups on the first 80 characters, not fewer', () => {
    const base = 'p'.repeat(60);
    const out = keys([kp('a', base + ' alpha'), kp('b', base + ' beta')]);
    expect(out).toHaveLength(2);
  });
});
