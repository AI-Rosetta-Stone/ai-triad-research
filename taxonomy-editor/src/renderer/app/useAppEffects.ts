// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581: the shell-level effects of MainApp (menu and cross-window requests, theme, pane spacing, responsive attributes, the screenshot
// hotkey), moved out unchanged. Each is its own hook so MainApp keeps the original order.

import { useEffect } from 'react';
import { api } from '@bridge';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useFlag } from '../hooks/useFeatureFlags';
import { resolveColorScheme, tabForFocusedNode, themeColorOf } from './appHelpers';
import { useTopic } from '../topic/TopicProvider';

/** Listen for menu-triggered taxonomy reload. */
export function useReloadTaxonomyRequests(): void {
  useEffect(() => {
    const unsub = api.onReloadTaxonomy(() => {
      void useTaxonomyStore.getState().loadAll(true);
    });
    return unsub;
  }, []);
}

/** Listen for external focus-node requests (e.g. from summary-viewer). */
export function useFocusNodeRequests(): void {
  const topic = useTopic();
  useEffect(() => {
    const unsub = api.onFocusNode((nodeId: string) => {
      const store = useTaxonomyStore.getState();
      const tab = tabForFocusedNode(nodeId, topic); // determined by the node id prefix
      if (!tab) return; // Unknown prefix
      store.navigateToNode(tab as Parameters<typeof store.navigateToNode>[0], nodeId);
    });
    return unsub;
  }, [topic]);
}

/** Apply theme on mount and listen for system preference changes. */
export function useThemeEffect(colorScheme: string): void {
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const resolved = resolveColorScheme(colorScheme, () => window.matchMedia('(prefers-color-scheme: dark)').matches);
      root.setAttribute('data-theme', resolved);
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColorOf(resolved));
    };
    apply();

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => { if (colorScheme === 'system') apply(); };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [colorScheme]);
}

/** Apply pane spacing. */
export function usePaneSpacingAttr(paneSpacing: string): void {
  useEffect(() => {
    document.documentElement.setAttribute('data-pane-spacing', paneSpacing);
  }, [paneSpacing]);
}

/** Apply the responsive breakpoint attribute. */
export function useBreakpointAttr(breakpoint: string): void {
  useEffect(() => {
    document.documentElement.setAttribute('data-breakpoint', breakpoint);
  }, [breakpoint]);
}

/** Apply the touch attribute. */
export function useTouchAttr(isTouch: boolean): void {
  useEffect(() => {
    document.documentElement.setAttribute('data-touch', String(isTouch));
  }, [isTouch]);
}

/** Screenshot capture: Ctrl+Shift+S — resizes to 960x600, captures, saves via dialog. */
export function useScreenshotHotkey(): void {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'S') {
        e.preventDefault();
        void api.captureScreenshot({ width: 960, height: 600 });
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}

/** OR both build flags — mirrors the navConfig Op-Eds gate (anyFlag: electron||web). Gates
 *  BOTH the tab render and must stay in sync with the nav gate, else the button shows
 *  (via env-web-opeds) but the panel never mounts on web → blank content area (t/2646). */
export function useOpedsFlag(): boolean {
  const opedsElectronFlag = useFlag('env-electron-opeds');
  const opedsWebFlag = useFlag('env-web-opeds');
  return opedsElectronFlag || opedsWebFlag;
}
