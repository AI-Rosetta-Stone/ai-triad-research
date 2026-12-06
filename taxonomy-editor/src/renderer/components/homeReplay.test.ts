// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1382: which community debates the Home link may open, and the random pick.

import { describe, it, expect } from 'vitest';
import type { CommunityDebate } from '../hooks/useCommunityStore';
import { isHomeReplayCandidate, homeReplayCandidates, pickHomeReplay, homeReplayPath, pickFromSource, HOME_REPLAY_MIN_TURNS, type HomeReplaySource } from './homeReplay';

const d = (over: Partial<CommunityDebate> = {}): CommunityDebate =>
  ({ id: 'a', title: 't', created_at: '', updated_at: '', phase: 'closed', turn_count: 10, camps: ['acc', 'saf', 'skp'], ...over }) as CommunityDebate;

describe('isHomeReplayCandidate (t/1382)', () => {
  it('accepts a closed debate with at least 10 turns and all three camps', () => {
    expect(HOME_REPLAY_MIN_TURNS).toBe(10);
    expect(isHomeReplayCandidate(d())).toBe(true);
    expect(isHomeReplayCandidate(d({ turn_count: 40 }))).toBe(true);
  });
  it.each([
    ['not closed', { phase: 'running' }],
    ['no phase', { phase: undefined }],
    ['9 turns', { turn_count: 9 }],
    ['turn count unknown', { turn_count: undefined }],
    ['two camps', { camps: ['acc', 'skp'] }],
    ['camps unknown', { camps: undefined }],
    ['no id', { id: '' }],
  ] as const)('rejects %s', (_n, over) => {
    expect(isHomeReplayCandidate(d(over as Partial<CommunityDebate>))).toBe(false);
  });
});

describe('pickHomeReplay (t/1382)', () => {
  const list = [d({ id: 'x', phase: 'running' }), d({ id: 'b' }), d({ id: 'c' }), d({ id: 'e', turn_count: 3 })];
  it('picks only among candidates, by the random number', () => {
    expect(homeReplayCandidates(list).map(x => x.id)).toEqual(['b', 'c']);
    expect(pickHomeReplay(list, () => 0)?.id).toBe('b');
    expect(pickHomeReplay(list, () => 0.99)?.id).toBe('c');
    expect(pickHomeReplay(list, () => 1)?.id).toBe('c'); // never out of range
  });
  it('returns null when nothing qualifies', () => {
    expect(pickHomeReplay([], () => 0.5)).toBeNull();
    expect(pickHomeReplay([d({ phase: 'running' })], () => 0.5)).toBeNull();
  });
  it('builds the in-app path with the from=home flag: community opens as community, local as the reader\'s own', () => {
    expect(homeReplayPath('abc-123')).toBe('/debate/abc-123?community=1&from=home');
    expect(homeReplayPath('abc-123', 'community')).toBe('/debate/abc-123?community=1&from=home');
    expect(homeReplayPath('abc-123', 'local')).toBe('/debate/abc-123?from=home');
  });
  it('encodes the id: a reserved character cannot change the path or add a query parameter', () => {
    expect(homeReplayPath('a/b?c=d&e#f g')).toBe('/debate/a%2Fb%3Fc%3Dd%26e%23f%20g?community=1&from=home');
    expect(homeReplayPath('a/b?c', 'local')).toBe('/debate/a%2Fb%3Fc?from=home');
  });
});

describe('pickFromSource (t/1382, TL p/157#62): one picker, the source injected', () => {
  const rows = [d({ id: 'x', phase: 'running' }), d({ id: 'b' }), d({ id: 'c', camps: ['acc'] })];
  it.each(['community', 'local'] as const)('picks from the %s list with the same filter', async (kind) => {
    const source: HomeReplaySource = { kind, list: async () => rows };
    const r = await pickFromSource(source, () => 0.9);
    expect(r.picked?.id).toBe('b'); // the only closed, 10+ turns, three-camp row
    expect(r.listed).toBe(3);
  });
  it.each(['community', 'local'] as const)('%s: no candidate gives picked null and the list size', async (kind) => {
    expect((await pickFromSource({ kind, list: async () => [] })).picked).toBeNull();
    const r = await pickFromSource({ kind, list: async () => [d({ phase: 'running' })] });
    expect(r).toEqual({ picked: null, listed: 1 });
  });
  it('a failed list rejects (the hook logs it) and a non-array answer counts as empty', async () => {
    await expect(pickFromSource({ kind: 'local', list: async () => { throw new Error('disk'); } })).rejects.toThrow('disk');
    expect(await pickFromSource({ kind: 'local', list: async () => ({}) as unknown as unknown[] })).toEqual({ picked: null, listed: 0 });
  });
});
