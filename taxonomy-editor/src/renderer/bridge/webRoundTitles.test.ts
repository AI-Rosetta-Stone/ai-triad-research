import { describe, it, expect, vi } from 'vitest';
import { webRoundTitles, ROUND_TITLES_TIMEOUT_MS } from './webRoundTitles';

const ATTEMPT = { at: '2026-12-16T00:00:00.000Z', outcome: 'stored' };
const err = (httpStatus: number) => Object.assign(new Error('x'), { httpStatus });

describe('webRoundTitles (t/2294 web half)', () => {
  it('posts the id only, with the long timeout, and answers the stored fields', async () => {
    const post = vi.fn().mockResolvedValue({ due: true, stored: true, round_titles: { r1: 'A' }, round_titles_attempt: ATTEMPT });
    expect(await webRoundTitles(post as never)('d 1')).toEqual({ round_titles: { r1: 'A' }, round_titles_attempt: ATTEMPT });
    expect(post).toHaveBeenCalledWith('/api/debates/d%201/round-titles', undefined, { timeoutMs: ROUND_TITLES_TIMEOUT_MS });
  });

  it('a skipped or failed attempt has no titles but still answers the attempt', async () => {
    const post = vi.fn().mockResolvedValue({ due: true, stored: false, round_titles_attempt: { at: ATTEMPT.at, outcome: 'skipped', reason: 'user-daily-limit' } });
    expect(await webRoundTitles(post as never)('d1')).toEqual({ round_titles_attempt: { at: ATTEMPT.at, outcome: 'skipped', reason: 'user-daily-limit' } });
  });

  it('nothing due and nothing stored answers null', async () => {
    expect(await webRoundTitles(vi.fn().mockResolvedValue({ due: false }) as never)('d1')).toBeNull();
  });

  it('409 (a run in flight) and 403 (anonymous) answer null', async () => {
    for (const s of [409, 403]) expect(await webRoundTitles(vi.fn().mockRejectedValue(err(s)) as never)('d1')).toBeNull();
  });

  it('any other failure rejects', async () => {
    await expect(webRoundTitles(vi.fn().mockRejectedValue(err(500)) as never)('d1')).rejects.toThrow('x');
    await expect(webRoundTitles(vi.fn().mockRejectedValue(new Error('x')) as never)('d1')).rejects.toThrow('x');
  });
});
