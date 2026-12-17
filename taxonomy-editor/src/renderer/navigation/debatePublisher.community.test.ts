// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2467 (t/2466): a community debate, or a copy of one, is never published again. The location bar offers Copy link only; the server's two refusal codes
// read as one sentence; the predicate is true for both origins and false for the viewer's own debate.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ isElectronMode: () => false, api: {} }));
const submitItem = vi.fn();
vi.mock('../hooks/useCommunityStore', () => ({ useCommunityStore: { getState: () => ({ submitItem, approveSubmission: vi.fn() }) } }));
let active: Record<string, unknown> | null = null;
vi.mock('../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({ activeDebate: active }) } }));
vi.mock('../hooks/useFeatureFlags', () => ({ useFeatureFlagStore: { getState: () => ({ flags: {} }) } }));
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ communityServerUrl: 'https://c' }) } }));
vi.mock('../bridge/sessionAnonymity', () => ({ isSessionAnonymous: () => false }));

import './debatePublisher';
import { getPlacePublisher } from './shareProvider';
import { shareActionFor } from './placeActions';
import { isCommunityDebate, isAlreadyCommunityError, ALREADY_COMMUNITY_MESSAGE } from '../lib/isCommunityDebate';
import type { PlaceInfo } from './types';

const place: PlaceInfo = { tool: 'debate', placeKey: 'debate:d1', path: '/debate/d1', label: 'L', crumbs: [] };

beforeEach(() => { submitItem.mockReset(); active = null; });

describe('isCommunityDebate', () => {
  it('is true for a published community debate and for a copy of one, false for your own', () => {
    expect(isCommunityDebate({ id: 'a', community_metadata: { approved_at: 'x' } })).toBe(true);
    expect(isCommunityDebate({ id: 'b', copied_from_community: 'c1' })).toBe(true);
    expect(isCommunityDebate({ id: 'c' })).toBe(false);
    expect(isCommunityDebate(null)).toBe(false);
    expect(isCommunityDebate(undefined)).toBe(false);
  });
  it('reads both server codes as the one sentence', () => {
    expect(isAlreadyCommunityError(new Error('409 already_published'))).toBe(true);
    expect(isAlreadyCommunityError(new Error('{"error":"already-community-item"}'))).toBe(true);
    expect(isAlreadyCommunityError(new Error('boom'))).toBe(false);
    expect(ALREADY_COMMUNITY_MESSAGE).toBe('This debate is already in the community.');
  });
});

describe('the location bar share action', () => {
  it('your own debate can still be published', () => {
    active = { id: 'd1' };
    expect(shareActionFor(place, { desktop: false }).kind).toBe('publish');
  });
  it('a community debate, or a copy of one, offers Copy link only', () => {
    for (const origin of [{ community_metadata: { approved_at: 'x' } }, { copied_from_community: 'c1' }]) {
      active = { id: 'd1', ...origin };
      expect(shareActionFor(place, { desktop: false })).toEqual({ kind: 'address', label: 'Copy link' });
    }
  });
  it('a refused re-share shows the one sentence', async () => {
    active = { id: 'd1' };
    submitItem.mockRejectedValue(new Error("Error invoking remote method 'x': already_published"));
    await expect(getPlacePublisher(place)!.publish()).rejects.toThrow(ALREADY_COMMUNITY_MESSAGE);
  });
});
