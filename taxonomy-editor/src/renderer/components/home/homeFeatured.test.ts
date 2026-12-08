// t/1491 (t/1487, PI D-66): Home's featured-debate pick, both paths: the configured pool and the homeReplay fallback.
import { describe, it, expect } from 'vitest';
import { pickFeatured, shuffled, HOME_FEATURED_COUNT, type FeaturedRow } from './homeFeatured';

const row = (id: string, over: Partial<FeaturedRow> = {}): FeaturedRow => ({ id, title: `T ${id}`, created_at: '2026-12-01T00:00:00Z', phase: 'closed', turn_count: 12, camps: ['acc', 'saf', 'skp'], ...over });
const first = () => 0;

describe('pickFeatured', () => {
  it('draws three from the configured pool, skipping pool ids that are not listed', () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map(id => row(id));
    const picked = pickFeatured(rows, ['a', 'b', 'c', 'd', 'ghost'], first);
    expect(picked).toHaveLength(HOME_FEATURED_COUNT);
    for (const p of picked) expect(['a', 'b', 'c', 'd']).toContain(p.id);
  });

  it('a pool debate need not pass the homeReplay rules (the owner chose it)', () => {
    const picked = pickFeatured([row('a', { turn_count: 2, phase: 'running' })], ['a'], first);
    expect(picked.map(p => p.id)).toEqual(['a']);
  });

  it('with an empty pool, only homeReplay candidates qualify: closed, 10+ turns, all three camps', () => {
    const rows = [row('ok'), row('open', { phase: 'running' }), row('short', { turn_count: 9 }), row('twocamps', { camps: ['acc', 'saf'] })];
    expect(pickFeatured(rows, [], first).map(p => p.id)).toEqual(['ok']);
  });

  it('is random: a different random source gives a different pick of the pool', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => row(id));
    const a = pickFeatured(rows, [], () => 0).map(p => p.id).join();
    const b = pickFeatured(rows, [], () => 0.99).map(p => p.id).join();
    expect(a).not.toBe(b);
  });

  it('returns fewer than three when fewer are available, and nothing (section hidden) when none are', () => {
    expect(pickFeatured([row('a'), row('b')], [], first)).toHaveLength(2);
    expect(pickFeatured([row('short', { turn_count: 1 })], [], first)).toEqual([]);
    expect(pickFeatured([], ['a'], first)).toEqual([]);
  });

  it('the card carries title, turns and a dated label; a row with no title is skipped', () => {
    const [card] = pickFeatured([row('a', { title: 'Hello' }), { ...row('b'), title: '' }], [], first);
    expect(card).toEqual({ id: 'a', title: 'Hello', turns: 12, date: 'Dec 1, 2026' });
  });

  it('shuffled keeps every item', () => {
    expect(shuffled([1, 2, 3, 4]).sort()).toEqual([1, 2, 3, 4]);
  });
});

describe('pickFeatured edges (t/1504)', () => {
  it('a row with no numeric turn_count has turns null on its card', () => {
    const [card] = pickFeatured([row('a', { turn_count: undefined })], ['a'], first);
    expect(card.turns).toBeNull();
  });
  it('rows with an empty or non-string id are skipped', () => {
    const rows = [row(''), { ...row('b'), id: 7 as unknown as string }, row('ok')];
    expect(pickFeatured(rows, ['', 'ok'], first).map(p => p.id)).toEqual(['ok']);
  });
});
