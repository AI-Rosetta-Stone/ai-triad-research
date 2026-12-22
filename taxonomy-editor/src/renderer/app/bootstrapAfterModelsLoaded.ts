// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { api } from '@bridge';
import type { TopicContext } from '@lib/topic/browser';
import { setSessionAnonymous } from '../bridge/sessionAnonymity';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { initDebateSessions, useDebateStore } from '../hooks/useDebateStore';
import { useChatStore } from '../hooks/useChatStore';
import { useOpEdStore } from '../hooks/useOpEdStore';
import { useInquiryStore } from '../hooks/useInquiryStore';
import { installNavSubscriber } from '../navigation/subscriber';
import { restorePath } from '../navigation/restore';
import { installUnsavedEditsGuard } from '../navigation/unloadGuard';
import { navHistory } from '../navigation';
import { initAnalyticsSession } from '../lib/initAnalyticsSession';
import { getClientConfig, initClientConfig } from '../lib/clientConfig';

/** t/4628: runs once `initAIModels()` has resolved (so the anonymous-default target reflects the
 *  LIVE ai-models.json defaults, not the bundled pre-load snapshot), applies the anonymous-session
 *  model/backend override if needed, then proceeds with the rest of app bootstrap. Shared by all
 *  four `initAIModels().then(...)` call sites so none of them can drift from the others. */
export async function bootstrapAfterModelsLoaded(topic: TopicContext, loadAllFn: () => void | Promise<void>): Promise<void> {
  const isAnonymous = await api.checkAnonymousSession();
  setSessionAnonymous(isAnonymous); // t/1510: the free-pool refusal lines differ for a guest and a signed-in visitor
  useTaxonomyStore.getState().applyAnonymousSessionDefaults(isAnonymous);
  void loadAllFn();
  initAnalyticsSession();
  // t/4640: install navigation subscriber to maintain history stack (buttons/shortcuts)
  // The open item lives in each tool's own store, so the subscriber listens to all of them.
  installNavSubscriber(topic, {
    taxonomy: useTaxonomyStore,
    debate: useDebateStore,
    chat: useChatStore,
    opEd: useOpEdStore,
    inquiry: useInquiryStore,
  }, navHistory, (path) => restorePath(topic, path));
  installUnsavedEditsGuard(useTaxonomyStore); // t/4640 AC6
  // t/2587, t/2783: the offered tools come from the config answer, so the debate store waits for it, and only it: navigation and the unsaved-edits guard above never wait on a network call.
  await initClientConfig();
  const offeredTools = getClientConfig().topic?.tools;
  if (offeredTools === undefined || offeredTools === 'all' || offeredTools.includes('debate')) initDebateSessions(); // do not start the debate store for a topic that does not offer it
}
