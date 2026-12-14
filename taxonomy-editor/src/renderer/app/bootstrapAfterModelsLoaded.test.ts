// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1b: the bootstrap hands the topic it was given to the nav subscriber (taken once at install) and to the restore callback it
// passes, rather than reading one from anywhere. Everything the bootstrap touches is mocked; the topic is the only real thing.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';

const installNavSubscriber = vi.fn();
const restorePath = vi.fn();
const loadAll = vi.fn();

vi.mock('@bridge', () => ({ api: { checkAnonymousSession: vi.fn().mockResolvedValue(false) } }));
vi.mock('../bridge/sessionAnonymity', () => ({ setSessionAnonymous: vi.fn() }));
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ applyAnonymousSessionDefaults: vi.fn() }) } }));
vi.mock('../hooks/useDebateStore', () => ({ initDebateSessions: vi.fn(), useDebateStore: { name: 'debate-store' } }));
vi.mock('../hooks/useChatStore', () => ({ useChatStore: { name: 'chat-store' } }));
vi.mock('../hooks/useOpEdStore', () => ({ useOpEdStore: { name: 'oped-store' } }));
vi.mock('../hooks/useInquiryStore', () => ({ useInquiryStore: { name: 'inquiry-store' } }));
vi.mock('../navigation/subscriber', () => ({ installNavSubscriber: (...args: unknown[]) => installNavSubscriber(...args) }));
vi.mock('../navigation/restore', () => ({ restorePath: (...args: unknown[]) => restorePath(...args) }));
vi.mock('../navigation/unloadGuard', () => ({ installUnsavedEditsGuard: vi.fn() }));
vi.mock('../navigation', () => ({ navHistory: { name: 'nav-history' } }));
vi.mock('../lib/initAnalyticsSession', () => ({ initAnalyticsSession: vi.fn() }));

const { bootstrapAfterModelsLoaded } = await import('./bootstrapAfterModelsLoaded');

function otherTopic() {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'bootstrap-topic' };
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('bootstrapAfterModelsLoaded passes its topic down (t/1970 S1b)', () => {
  beforeEach(() => { installNavSubscriber.mockClear(); restorePath.mockClear(); loadAll.mockClear(); });

  it.each([['the built-in context', BUILTIN_AI_CONTEXT], ['another context', otherTopic()]])('%s: the subscriber is installed with that topic and the stores, history and a restore bound to it', async (_name, topic) => {
    await bootstrapAfterModelsLoaded(topic, loadAll);

    expect(installNavSubscriber).toHaveBeenCalledTimes(1);
    const [subscriberTopic, stores, history, restore] = installNavSubscriber.mock.calls[0];
    expect(subscriberTopic).toBe(topic);
    expect(Object.keys(stores as object)).toEqual(['taxonomy', 'debate', 'chat', 'opEd', 'inquiry']);
    expect(history).toEqual({ name: 'nav-history' });

    (restore as (path: string) => void)('/taxonomy/skp');
    expect(restorePath).toHaveBeenCalledWith(topic, '/taxonomy/skp');
    expect(loadAll).toHaveBeenCalledTimes(1);
  });
});
