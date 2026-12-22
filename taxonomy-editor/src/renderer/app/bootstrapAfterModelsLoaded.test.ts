// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1b: the bootstrap hands the topic it was given to the nav subscriber (taken once at install) and to the restore callback it
// passes, rather than reading one from anywhere. Everything the bootstrap touches is mocked; the topic is the only real thing.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';

const installNavSubscriber = vi.fn();
const restorePath = vi.fn();
const loadAll = vi.fn();
const setSessionAnonymous = vi.fn();
const applyAnonymousSessionDefaults = vi.fn();
const initDebateSessions = vi.fn();
const initAnalyticsSession = vi.fn();
const installUnsavedEditsGuard = vi.fn();
const checkAnonymousSession = vi.fn();
const taxonomyStoreMock = { getState: () => ({ applyAnonymousSessionDefaults }) };

vi.mock('@bridge', () => ({ api: { checkAnonymousSession: (...args: unknown[]) => checkAnonymousSession(...args) } }));
vi.mock('../bridge/sessionAnonymity', () => ({ setSessionAnonymous: (...args: unknown[]) => setSessionAnonymous(...args) }));
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: taxonomyStoreMock }));
vi.mock('../hooks/useDebateStore', () => ({ initDebateSessions: (...args: unknown[]) => initDebateSessions(...args), useDebateStore: { name: 'debate-store' } }));
vi.mock('../hooks/useChatStore', () => ({ useChatStore: { name: 'chat-store' } }));
vi.mock('../hooks/useOpEdStore', () => ({ useOpEdStore: { name: 'oped-store' } }));
vi.mock('../hooks/useInquiryStore', () => ({ useInquiryStore: { name: 'inquiry-store' } }));
vi.mock('../navigation/subscriber', () => ({ installNavSubscriber: (...args: unknown[]) => installNavSubscriber(...args) }));
vi.mock('../navigation/restore', () => ({ restorePath: (...args: unknown[]) => restorePath(...args) }));
vi.mock('../navigation/unloadGuard', () => ({ installUnsavedEditsGuard: (...args: unknown[]) => installUnsavedEditsGuard(...args) }));
vi.mock('../navigation', () => ({ navHistory: { name: 'nav-history' } }));
vi.mock('../lib/initAnalyticsSession', () => ({ initAnalyticsSession: (...args: unknown[]) => initAnalyticsSession(...args) }));
let clientConfig: { topic?: { tools?: 'all' | string[] } } = { topic: { tools: 'all' } };
let configInit: () => Promise<void> = async () => {};
vi.mock('../lib/clientConfig', () => ({ getClientConfig: () => clientConfig, initClientConfig: () => configInit() }));

const { bootstrapAfterModelsLoaded } = await import('./bootstrapAfterModelsLoaded');

function otherTopic() {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'bootstrap-topic' };
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('bootstrapAfterModelsLoaded passes its topic down (t/1970 S1b)', () => {
  beforeEach(() => {
    for (const m of [installNavSubscriber, restorePath, loadAll, setSessionAnonymous, applyAnonymousSessionDefaults, initDebateSessions, initAnalyticsSession, installUnsavedEditsGuard, checkAnonymousSession]) m.mockClear();
    clientConfig = { topic: { tools: 'all' } };
    configInit = async () => {};
    checkAnonymousSession.mockResolvedValue(false);
  });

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

  it.each([true, false])('the rest of the bootstrap runs once, with the anonymity answer %s', async (isAnonymous) => {
    checkAnonymousSession.mockResolvedValue(isAnonymous);
    await bootstrapAfterModelsLoaded(BUILTIN_AI_CONTEXT, loadAll);

    expect(setSessionAnonymous).toHaveBeenCalledExactlyOnceWith(isAnonymous);
    expect(applyAnonymousSessionDefaults).toHaveBeenCalledExactlyOnceWith(isAnonymous);
    expect(initDebateSessions).toHaveBeenCalledTimes(1);
    expect(initAnalyticsSession).toHaveBeenCalledTimes(1);
    expect(installUnsavedEditsGuard).toHaveBeenCalledExactlyOnceWith(taxonomyStoreMock);
    expect(loadAll).toHaveBeenCalledTimes(1);
  });

  it('navigation and the unsaved-edits guard are installed before, and never wait on, the config answer (t/2783)', async () => {
    let release: () => void = () => {};
    configInit = () => new Promise<void>((resolve) => { release = resolve; });
    const done = bootstrapAfterModelsLoaded(otherTopic(), loadAll);
    await new Promise((r) => setTimeout(r, 20));
    expect(installNavSubscriber).toHaveBeenCalledTimes(1);
    expect(installUnsavedEditsGuard).toHaveBeenCalledTimes(1);
    expect(initDebateSessions).not.toHaveBeenCalled(); // the debate decision waits for the config
    release();
    await done;
    expect(initDebateSessions).toHaveBeenCalledTimes(1); // the topic's tools are 'all'
  });

  it('does not start the debate store for a reading-only topic, but keeps the rest of bootstrap (t/2587)', async () => {
    clientConfig = { topic: { tools: [] } };
    await bootstrapAfterModelsLoaded(otherTopic(), loadAll);
    expect(initDebateSessions).not.toHaveBeenCalled();
    expect(initAnalyticsSession).toHaveBeenCalledTimes(1);
    expect(installNavSubscriber).toHaveBeenCalledTimes(1);
    expect(loadAll).toHaveBeenCalledTimes(1);
  });
});
