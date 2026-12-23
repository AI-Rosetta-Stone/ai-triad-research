// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2604: the web-only read of the current topic's public manifest. The default topic and Electron never call this helper.
// It goes through the bridge's resilience layer, never a bare renderer fetch, and records every failed load before throwing.

import { ActionableError } from '@lib/debate/errors';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { pageAddress } from '../lib/siteAddress';
import { resilientFetch, categorizeEndpoint } from './resilience';

export interface TopicManifestAnswer {
  id: string;
  isDefault: boolean;
  tools: 'all' | string[];
  manifest: unknown;
}

function failure(fn: 'getTopicManifest' | 'getTopicPageCopy', code: string, problem: string, httpStatus?: number): ActionableError {
  return new ActionableError({
    goal: 'Load the topic for this page',
    problem,
    location: `src/renderer/bridge/topicManifest.ts ${fn}`,
    nextSteps: httpStatus === 404 ? ['Check the topic id in the address, or return to the default topic.'] : ['Try again later. The default topic is never substituted for this page.'],
    code,
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
}

export async function getTopicManifest(topicId: string): Promise<TopicManifestAnswer> {
  try {
    const res = await resilientFetch('/api/topic', {}, { timeoutMs: 15_000, maxRetries: 1, critical: false, category: categorizeEndpoint('/api/topic', 'GET') });
    if (res.status === 404) throw failure('getTopicManifest', 'topic_unknown', `Topic '${topicId}' does not exist.`, 404);
    if (res.status === 503) throw failure('getTopicManifest', 'topic_unavailable', `Topic '${topicId}' is unavailable right now.`, 503);
    if (!res.ok) throw failure('getTopicManifest', 'topic_load_failed', `The topic manifest request failed with HTTP ${res.status}.`, res.status);
    const answer = await res.json() as TopicManifestAnswer;
    if (answer.id !== topicId) throw failure('getTopicManifest', 'topic_load_failed', `The server answered topic '${answer.id}' when '${topicId}' was requested.`);
    return answer;
  } catch (err) {
    const e = err instanceof ActionableError ? err : failure('getTopicManifest', 'topic_load_failed', `The topic manifest could not be loaded: ${String(err)}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message: `Topic manifest load failed (${e.code})`, error: { name: e.name, message: e.message, stack: e.stack } });
    throw e;
  }
}

/** The page waits this long for the optional copy, then shows without it: one try, so a hanging route holds the page no longer. */
const PAGE_COPY_TIMEOUT_MS = 3_000;

/**
 * t/2930 (t/2868): the current topic's page-copy wording slots (`GET /api/topic/page-copy`), asked once while the page loads. Every slot is optional on screen
 * (`ifAbsent: 'omit'`), so a failure never blocks the page: it answers no slots and is recorded.
 */
export async function getTopicPageCopy(topicId: string): Promise<Record<string, unknown>> {
  try {
    const res = await resilientFetch('/api/topic/page-copy', {}, { timeoutMs: PAGE_COPY_TIMEOUT_MS, maxRetries: 0, critical: false, category: categorizeEndpoint('/api/topic/page-copy', 'GET') });
    if (!res.ok) throw failure('getTopicPageCopy', 'topic_load_failed', `The page-copy request failed with HTTP ${res.status}.`, res.status);
    const answer = await res.json() as { id?: unknown; slots?: unknown };
    if (answer.id !== topicId) throw failure('getTopicPageCopy', 'topic_load_failed', `The server answered topic '${String(answer.id)}' when '${topicId}' was requested.`);
    if (typeof answer.slots !== 'object' || answer.slots === null || Array.isArray(answer.slots)) throw failure('getTopicPageCopy', 'topic_load_failed', 'The page-copy answer has no slots object.');
    return answer.slots as Record<string, unknown>;
  } catch (err) {
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-entry', level: 'warn', message: `Page copy for topic '${topicId}' could not be loaded; the page shows without it`, error: { name: e.name, message: e.message, stack: e.stack } });
    return {};
  }
}
