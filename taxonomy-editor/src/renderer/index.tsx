// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { DebateSubmitDialogHost } from './components/shared/DebateSubmitDialog';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource/source-serif-4/400.css';
import '@fontsource/source-serif-4/600.css';
import '@fontsource-variable/jetbrains-mono';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { TopicProvider } from './topic/TopicProvider';
import { CampColorTokens } from './topic/CampColorTokens';
import { resolveEntryTopic } from './topic/entryTopic';
import { TopicLoadError } from './topic/TopicLoadError';
import { bindDocumentTopic } from './topic/documentTopic';
import { rememberTopicOpened } from './topic/rememberedState';
import { bindDocumentPersonas } from './topic/personas';
import { loadPersonas } from './topic/loadPersonas';
import { api } from '@bridge';
import { useTaxonomyStore } from './hooks/useTaxonomyStore';
import { useDebateStore } from './hooks/useDebateStore';
import { installUnloadReasonReport } from './navigation/unloadReason';
import { ClosingAfterSave } from './components/sync/ClosingAfterSave';
import { App } from './App';
import { PublicPovView } from './components/PublicPovView';
import { PublicOpEdView } from './components/PublicOpEdView';
import { PublicOpEdIndexView } from './components/PublicOpEdIndexView';
import { PublicInquiryView } from './components/PublicInquiryView';
import { PublicSourceMarkView } from './components/sourceMark/PublicSourceMarkView';
import { CommunityDraftView } from './components/communityDraft/CommunityDraftView';
import { installVitePreloadRecovery } from './lib/vitePreloadRecovery';
import './BaseReset.css'; // t/4647: global [hidden] reset, loaded before styles.css
import './LibraryTheme.css'; // loaded before styles.css, as its @import was (keeps styles.css under its LOC ceiling)
import './styles.css';
import './responsive.css';
import { pagePath, pageTopic } from './lib/siteAddress';
import { publicViewOf } from './routing/publicView';
import { applyThemeToRoot, getStoredTheme } from './utils/theme';
import './Tooltip.css';
import './components/shared/ContextMenu.css';
import './components/shared/DialogOverlay.css';

// Public share link (t/1790, t/2728, t/3482, t/3628): a fully logged-out visitor to
// `/share/pov/:id`, `/share/oped/:shareId`, `/share/opeds`, or `/inquiries/:shareId`
// gets the slim read-only view — NOT the main app. The inquiry share path is `/inquiries/`
// (not `/share/inquiry/`, unlike the other three) to match ServerAPI's already-landed mint
// route (t/3626, PR #2405: `-> { shareId, url: '/inquiries/{shareId}' }`).
// Rendering App() here would run its feature-flag refresh (getFlags → session-
// recovering bridge helper) and mount MainApp/loadAll (auth + `/ws`), all of which
// would mint a session and violate the no-session invariant (TL, t/1787#2). Branch
// before App renders.
// Self-heal transient/stale CSS+chunk preload misses (t/3080). Registered before
// createRoot so it's live for any runtime dynamic import; App's import already ran
// initFlightRecorder(), so getGlobalRecorder() is available to the handler.
installVitePreloadRecovery();
applyThemeToRoot(getStoredTheme()); // t/2604: the error page gets the same saved/OS theme as the full app

const PUBLIC_VIEWS = { pov: <PublicPovView />, opedIndex: <PublicOpEdIndexView />, oped: <PublicOpEdView />, inquiry: <PublicInquiryView />, communityDraft: <CommunityDraftView />, sourceMark: <PublicSourceMarkView /> } as const; // t/2177 S2-4: publicViewOf (routing/publicView.ts) is tested
const kind = publicViewOf(pagePath());
const publicView = kind ? PUBLIC_VIEWS[kind] : null;

// t/1970 S2a (TL p/471#284): this document serves ONE topic for its whole life, so it is bound here, once, before the first render and so before any store
// action runs. Store actions and other non-React code read it with documentTopic(); components keep useTopic(). The provider below gets the SAME object.
// t/3048: the desktop's address names no topic, so the bridge (desktop only: `getOpenTopic`) says which topic the open pack is.
const resolvedTopic = await resolveEntryTopic(pageTopic(), undefined, undefined, api.getTopicPersonas, api.getOpenTopic);
if (resolvedTopic.kind === 'error') {
  // t/2604: a failed load shows no tool and never falls back to the built-in AI topic.
  createRoot(document.getElementById('root')!).render(<TopicLoadError error={resolvedTopic.error} detail={resolvedTopic.detail} restart={resolvedTopic.restart} />);
} else {
  bindDocumentTopic(resolvedTopic.context);
  rememberTopicOpened(); // t/3151: caches are kept for the five newest topics
  if (resolvedTopic.personas) bindDocumentPersonas(resolvedTopic.personas);
  // t/2749: the AI topic starts on the bundled personas and takes the pack's when they arrive. Not on a public view, which makes no session-minting call.
  else if (!publicView && resolvedTopic.context.id === BUILTIN_AI_CONTEXT.id) {
    void loadPersonas(BUILTIN_AI_CONTEXT.id, resolvedTopic.context.campKeys, api.getTopicPersonas, true).then(bindDocumentPersonas);
  }
  useTaxonomyStore.getState().setCampKeys(resolvedTopic.context.campKeys);
  if (!publicView) installUnloadReasonReport(useTaxonomyStore, useDebateStore); // t/3505
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/* The default is the built-in AI context; another topic is the SAME object built from its public answer. */}
      <TopicProvider topic={resolvedTopic.context}>
        <CampColorTokens />{/* t/2728: the camp colour tokens, from the topic's palette slots */}
        {publicView ?? <App />}
        {!publicView && <ClosingAfterSave />}{/* t/3708: every window */}
        {!publicView && <DebateSubmitDialogHost />}{/* t/3055: the one debate submit dialog, for every window */}
      </TopicProvider>
    </StrictMode>,
  );
}
