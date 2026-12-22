// t/1504 (Quality survivors, t/1487): mapper edge cases: date fallback, topic fallbacks, the last concluding entry, and loadHomeDebate's hide paths.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ load: vi.fn(), record: vi.fn() }));
vi.mock('@bridge', () => ({ api: { loadCommunityDebateSession: h.load } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('@lib/debate/synthesisView', () => ({ buildSynthesisView: (i: { synthesis: unknown }) => ({ marker: i.synthesis }) }));

import { toHomeDebate, loadHomeDebate } from './homeDebateData';

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the home synthesis takes the topic's camps (condition 1)
const concluding = (id: string, synthesis: unknown) => ({ id, type: 'concluding', metadata: { synthesis } });

describe('toHomeDebate edge cases', () => {
  it('takes the date from updated_at when created_at is absent, and prefers created_at when both exist', () => {
    expect(toHomeDebate('x', { title: 'T', updated_at: '2026-11-03T00:00:00Z' }, BUILTIN_AI_CONTEXT)?.date).toBe('Nov 3, 2026');
    expect(toHomeDebate('x', { title: 'T', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-11-03T00:00:00Z' }, BUILTIN_AI_CONTEXT)?.date).toBe('Dec 1, 2026');
  });
  it('title fallbacks: topic.original, a plain string topic, and a blank title are all handled', () => {
    expect(toHomeDebate('x', { topic: { original: 'Orig' } }, BUILTIN_AI_CONTEXT)?.title).toBe('Orig');
    expect(toHomeDebate('x', { topic: 'Plain' }, BUILTIN_AI_CONTEXT)?.title).toBe('Plain');
    expect(toHomeDebate('x', { title: '   ', topic: 'Plain' }, BUILTIN_AI_CONTEXT)?.title).toBe('Plain');
    expect(toHomeDebate('x', { topic: { final: '  ', original: 'Orig' } }, BUILTIN_AI_CONTEXT)?.title).toBe('Orig');
  });
  it('the LAST concluding entry with a synthesis wins; a later one without a synthesis is skipped', () => {
    const d = toHomeDebate('x', { title: 'T', transcript: [concluding('a', { n: 'first' }), concluding('b', { n: 'second' }), { id: 'c', type: 'concluding', metadata: {} }] }, BUILTIN_AI_CONTEXT);
    expect(d?.synthesis).toEqual({ marker: { n: 'second' } });
  });
  it('non-object transcript entries are ignored in the turn count', () => {
    expect(toHomeDebate('x', { title: 'T', transcript: [{ id: 'a' }, null, 'junk', 3] }, BUILTIN_AI_CONTEXT)?.turns).toBe(1);
  });
});

describe('loadHomeDebate', () => {
  beforeEach(() => { h.load.mockReset(); h.record.mockReset(); });
  it('returns the mapped debate with no WARN', async () => {
    h.load.mockResolvedValue({ title: 'T' });
    expect((await loadHomeDebate('x', BUILTIN_AI_CONTEXT))?.title).toBe('T');
    expect(h.record).not.toHaveBeenCalled();
  });
  it('found:false returns null and records a WARN naming the id', async () => {
    h.load.mockResolvedValue({ found: false });
    expect(await loadHomeDebate('gone', BUILTIN_AI_CONTEXT)).toBeNull();
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', level: 'warn', message: expect.stringContaining('gone') }));
  });
  it('a rejected load returns null and records a WARN with the error', async () => {
    h.load.mockRejectedValue(new Error('boom'));
    expect(await loadHomeDebate('bad', BUILTIN_AI_CONTEXT)).toBeNull();
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('bad'), error: expect.objectContaining({ message: expect.stringContaining('boom') }) }));
  });
});
