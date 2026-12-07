// t/1491 (t/1487, PI D-66): Home's featured debates. Three picked at random per visit from the configured pool
// (home.featuredDebateIds, up to 50), skipping ids that are not in the community list. With an empty pool, three drawn at
// random from the community debates that pass the homeReplay rules (closed, 10+ turns, all three camps): the same filter,
// imported, not copied. Fewer than one available hides the section.
import { homeReplayCandidates, type HomeReplayRow } from '../homeReplay';
import { formatHomeDate } from './homeDebateData';

export const HOME_FEATURED_COUNT = 3;

export interface FeaturedRow extends HomeReplayRow { title?: string; created_at?: string }
export interface FeaturedCard { id: string; title: string; turns: number | null; date: string }

/** Fisher-Yates on a copy; `random` is injectable for tests. */
export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(random() * (i + 1)));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function pickFeatured(rows: readonly FeaturedRow[], poolIds: readonly string[], random: () => number = Math.random): FeaturedCard[] {
  const usable = rows.filter(r => r && typeof r.id === 'string' && r.id !== '' && typeof r.title === 'string' && r.title.trim() !== '');
  const pool = new Set(poolIds);
  const candidates: FeaturedRow[] = pool.size > 0
    ? usable.filter(r => pool.has(r.id))
    : (homeReplayCandidates(usable) as FeaturedRow[]);
  return shuffled(candidates, random).slice(0, HOME_FEATURED_COUNT).map(r => ({
    id: r.id,
    title: r.title as string,
    turns: typeof r.turn_count === 'number' ? r.turn_count : null,
    date: formatHomeDate(r.created_at),
  }));
}
