// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3151: every key the app writes to browser storage is listed here with its class (FS-new-topic-flow, 'Remembered state').
// A new write fails this test until it is listed. A TOPIC key must be written through topicKey().

// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

type Class = 'session' | 'topic' | 'user';

/** "file | first argument of setItem" → class. Session = written to sessionStorage, so a restart clears it. */
const KEYS: Record<string, Class> = {
  "../../../lib/electron-shared/hooks/useResizablePanes.ts | storageKey": 'user',
  "bridge/webApiKeys.ts | `byok-${backend}`": 'session',
  "bridge/webApiKeys.ts | storageKey": 'session',
  "components/chat/ChatTab.tsx | CHAT_IN_PLACE_HINT_STORAGE_KEY": 'user',
  "components/community/AnonymousBanner.tsx | ANONYMOUS_NOTICE_DISMISSED_KEY": 'session',
  "components/conflict/ConflictsTab.tsx | topicKey(COLLAPSE_STORAGE_KEY)": 'topic',
  "components/conflict/ConflictsTab.tsx | topicKey(COLLAPSE_VERSION_KEY)": 'topic',
  "components/debate-diagnostics/chat/DiagnosticsChatSidebar.tsx | SESSION_HISTORY_KEY": 'session',
  "components/debate-diagnostics/chat/DiagnosticsChatSidebar.tsx | SESSION_MESSAGES_KEY": 'session',
  "components/debate-diagnostics/panel/DiagnosticsPanel.tsx | 'diag-panel-height'": 'user',
  "components/debate-workspace/pastEdit/pastEditDrafts.ts | topicKey(KEY)": 'topic',
  "components/debate-workspace/synthesisStorage.ts | topicKey(key)": 'topic',
  "components/debate-workspace/useDrawerWidth.ts | DRAWER_STORAGE_KEY": 'user',
  "components/debate/DebateExportOptionsDialog.tsx | EXPORT_OPTIONS_STORAGE_KEY": 'user',
  "components/debate/DebateTab.tsx | topicKey('debate-custom-order')": 'topic',
  "components/debate/HomeExampleBar.tsx | HOME_EXAMPLE_DISMISSED_KEY": 'session',
  "components/debate/NewDebateDialog.tsx | topicKey(LS_CUSTOM_PRESETS)": 'topic',
  "components/debate/NewDebateDialog.tsx | topicKey(LS_LAST_AUDIENCE)": 'topic',
  "components/debate/NewDebateDialog.tsx | topicKey(LS_TOPIC_QUEUE)": 'topic',
  "components/debate/SituationsTab.tsx | topicKey('taxonomy-editor-sit-collapsed')": 'topic',
  "components/debate/SituationsTab.tsx | topicKey('taxonomy-editor-sit-collapsed-version')": 'topic',
  "components/debate/SituationsTab.tsx | topicKey('taxonomy-editor-sit-hierarchy')": 'topic',
  "components/homeReplay.ts | HOME_REPLAY_SESSION_KEY": 'session',
  "components/inquiry/inquiryDraft.ts | topicKey(KEY)": 'topic',
  "components/opeds/OpEdTab.tsx | topicKey('oped-custom-order')": 'topic',
  "components/policy/SourcesSortControl.tsx | SOURCES_SORT_STORAGE_KEY": 'user',
  "components/settings/GeminiOnboardingModal.tsx | DISMISS_KEY": 'user',
  "components/settings/WhatsNewToast.tsx | STORAGE_KEY": 'user',
  "components/shared/DescriptionToggle.tsx | STORAGE_KEY": 'user',
  "components/shared/FreeTierDisclosure.tsx | key": 'user',
  "components/shared/LibraryGettingStarted.tsx | storageKey": 'user',
  "components/shared/useResizableColumns.ts | storageKey(pageId, columnId)": 'user',
  "components/taxonomy/NodeTree.tsx | key": 'session',
  "hooks/useDebateStore/store.ts | ACTIVE_DEBATE_KEY": 'session',
  "hooks/usePrecache.ts | topicKey(VERSION_KEY)": 'topic',
  "hooks/usePromptConfigStore.ts | WORKSPACE_DEFAULTS_KEY": 'user',
  "hooks/useResizablePanel.ts | STORAGE_KEY": 'user',
  "hooks/useResizablePanel.ts | opts.storageKey": 'user',
  "hooks/useSearchHistory.ts | topicKey(`${STORAGE_PREFIX}${area}`)": 'topic',
  "hooks/useSupportStore.ts | SEEN_KEY": 'user',
  "hooks/useTaxonomyStore/slices/analysisSlice.ts | topicKey(ANALYSIS_CACHE_KEY)": 'topic',
  "hooks/useTaxonomyStore/slices/settingsSlice.ts | 'taxonomy-editor-ai-backend'": 'user',
  "hooks/useTaxonomyStore/slices/settingsSlice.ts | 'taxonomy-editor-community-url'": 'user',
  "hooks/useTaxonomyStore/slices/settingsSlice.ts | 'taxonomy-editor-gemini-model'": 'user',
  "hooks/useTaxonomyStore/slices/settingsSlice.ts | 'taxonomy-editor-pane-spacing'": 'user',
  "hooks/useTaxonomyStore/slices/settingsSlice.ts | 'taxonomy-editor-zoom'": 'user',
  "hooks/useTaxonomyStore/slices/settingsSlice.ts | THEME_STORAGE_KEY": 'user',
  "hooks/useUsernameStore.ts | STORAGE_KEY": 'user',
  "lib/analyticsEmitter.ts | 'analytics_session_id'": 'session',
  "lib/flightRecorderInit.ts | 'flight-recorder-load-gen'": 'session',
  "lib/flightRecorderInit.ts | AUTH_REDIRECT_KEY": 'session',
  "lib/reloadScroll.ts | RELOAD_SCROLL_KEY": 'session',
  "lib/vitePreloadRecovery.ts | RELOAD_FLAG": 'session',
  "navigation/navHistory.ts | WebHistory.INDEX_KEY": 'session',
  "navigation/navHistory.ts | WebHistory.STACK_KEY": 'session',
  "navigation/toolMemory.ts | STORAGE_KEY": 'session',
  "topic/rememberedState.ts | RECENT_TOPICS_KEY": 'user',
  "utils/freePoolNotice.ts | REMEMBERED_KEY": 'user',
  "utils/retiredModelNotice.ts | RETIRED_MODEL_ACK_KEY": 'user',
  "utils/unsentEmbeddings.ts | UNSENT_EMBEDDINGS_KEY": 'user',
};

const RENDERER = resolve(__dirname, '..');
const ROOTS = [RENDERER, resolve(RENDERER, '../../../lib/electron-shared')];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === '__tests__') return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.|\.d\.ts$|^test/.test(name) ? [path] : [];
  });
}

/** The first argument of each `xStorage.setItem(`, read to the first top-level comma. */
function writes(text: string): { store: string; key: string }[] {
  return [...text.matchAll(/\b(local|session)Storage\??\.setItem\(/g)].map(m => {
    let depth = 0;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '{' || c === '[') depth++;
      else if (c === ')' || c === '}' || c === ']') depth--;
      else if (c === ',' && depth === 0) break;
    }
    return { store: m[1], key: text.slice(start, i).trim() };
  });
}

const found = new Map<string, string>();
for (const file of ROOTS.flatMap(sources)) {
  const rel = relative(RENDERER, file).replace(/\\/g, '/');
  for (const w of writes(readFileSync(file, 'utf8'))) found.set(`${rel} | ${w.key}`, w.store);
}

describe('remembered state: every persisted key has a class (t/3151)', () => {
  it('lists exactly the keys the code writes', () => {
    expect([...found.keys()].sort()).toEqual(Object.keys(KEYS).sort());
  });

  it('session keys live in sessionStorage; topic keys are written through topicKey()', () => {
    for (const [id, store] of found) {
      const cls = KEYS[id];
      expect(cls === 'session', `${id}: class ${cls} in ${store}Storage`).toBe(store === 'session');
      if (cls === 'topic') expect(id.split(' | ')[1], id).toMatch(/^topicKey\(/);
    }
  });
});
