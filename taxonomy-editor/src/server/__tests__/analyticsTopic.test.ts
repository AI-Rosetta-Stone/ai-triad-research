// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3094 (ADR-0004 condition 3): a stored event carries the topic of the request, and a usage query answers for one topic only.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { initAnalytics, appendEvents, queryAggregated, queryRawEvents, queryEngagement, querySubjectBreakdown, type AnalyticsEvent } from '../community/analytics.js';
import { configureCommunityTopicStores } from '../community/communityTopicStore.js';

const day = new Date().toISOString().slice(0, 10);
const event = (user: string, extra: Partial<AnalyticsEvent> = {}): AnalyticsEvent => ({
  user, session_id: `s-${user}`, timestamp: `${day}T10:00:00.000Z`, event_type: 'view.dwell', category: 'view',
  detail: { subject_id: 'n1', subject_type: 'node' }, duration_ms: 1000, ...extra,
});
const users = async (topic?: string): Promise<string[]> => (await queryRawEvents(day, day, undefined, undefined, { topic })).map((e) => e.user).sort();

let root: string;
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-topic-'));
  configureCommunityTopicStores({ defaultTopicId: 'ai', blobs: { get: () => { throw new Error('analytics opens no topic store'); } } });
  await initAnalytics(root);
});
afterEach(() => { configureCommunityTopicStores(null); fs.rmSync(root, { recursive: true, force: true }); });

describe('analytics events carry the topic of the request (t/3094)', () => {
  it('reads each topic\'s events under its own topic, and the default when none is asked for', async () => {
    await appendEvents([event('ann')], 'ai');
    await appendEvents([event('eve')], 'energy');

    expect(await users()).toEqual(['ann']);
    expect(await users('ai')).toEqual(['ann']);
    expect(await users('energy')).toEqual(['eve']);
    expect((await queryAggregated(day, day)).summary.totalEvents).toBe(1);
    expect((await queryAggregated(day, day, { topic: 'energy' })).users.map((u) => u.user)).toEqual(['eve']);
    expect((await querySubjectBreakdown(day, day, 'n1', 'user', undefined, { topic: 'energy' })).rows.map((r) => (r as { user: string }).user)).toEqual(['eve']);
    expect((await queryEngagement(day, day, new Set(['acc']), { topic: 'energy' })).users.map((u) => u.user)).toEqual(['eve']);
  });

  it('the request\'s topic replaces one the event already names', async () => {
    await appendEvents([event('eve', { topic: 'ai' })], 'energy');

    expect(await users('ai')).toEqual([]);
    expect(await users('energy')).toEqual(['eve']);
  });

  it('an event stored before topics is read as the default topic\'s, and its line is not rewritten', async () => {
    const file = path.join(root, 'analytics', `${day}.ndjson`);
    const line = JSON.stringify(event('old')) + '\n';
    fs.writeFileSync(file, line);

    expect(await users()).toEqual(['old']);
    expect(await users('energy')).toEqual([]);
    expect(fs.readFileSync(file, 'utf-8')).toBe(line);
  });
});
