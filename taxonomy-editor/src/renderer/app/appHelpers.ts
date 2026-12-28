// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581: pure decisions pulled out of MainApp (App.tsx) so each is a small, testable function.

import { nodePovFromIdIn } from '@lib/debate/nodeIdUtils';
import type { TopicContext } from '@lib/topic/browser';
import { isCampTab } from '../navigation/campTabs';

/** What the data-update check reports (the shape the server's /api/data/updates answers with). */
export interface DataUpdateInfo {
  available: boolean;
  behindCount: number;
  aheadCount: number;
  diverged: boolean;
  currentCommit?: string;
  remoteCommit?: string;
  error?: string;
}

export const THEME_COLORS: Record<string, string> = {
  light: '#ffffff',
  dark: '#111827',
  bkc: '#1f1f1f',
  harvard: '#A51C30',
};

const NO_POV_HEADER_TABS = ['rosetta-stone', 'situations', 'conflicts', 'cruxes', 'debate', 'chat', 'opeds', 'summaries', 'validation', 'organizations', 'inquiry', 'without-evidence'];

/** The active tab when it is one of the topic's camp tabs, else undefined (what usePrecache takes; t/2727: the topic's camps, not the AI three). */
export function activePovOf(activeTab: string, topic: TopicContext): string | undefined {
  return isCampTab(topic, activeTab) ? activeTab : undefined;
}

/** Phone, large phone and tablet get the hamburger and the mobile header. */
export function isMobileBreakpoint(breakpoint: string): boolean {
  return breakpoint === 'phone' || breakpoint === 'phone-lg' || breakpoint === 'tablet';
}

/** The perspective-tab header shows unless a toolbar panel is open or the tab is a tool tab. */
export function showPovHeaderFor(activeTab: string, toolbarPanel: string | null): boolean {
  return toolbarPanel === null && !NO_POV_HEADER_TABS.includes(activeTab);
}

/** The tab an external focus-node request opens, from the node id's prefix; null when the prefix is unknown. */
export function tabForFocusedNode(nodeId: string, topic: TopicContext): string | null {
  const pov = nodePovFromIdIn(topic, nodeId);
  if (pov) return pov;
  if (nodeId.startsWith('conflict-')) return 'conflicts';
  if (nodeId.startsWith('pol-')) return 'situations';
  return null;
}

/** 'system' follows the OS preference; any other scheme is itself. */
export function resolveColorScheme(colorScheme: string, prefersDark: () => boolean): string {
  if (colorScheme !== 'system') return colorScheme;
  return prefersDark() ? 'dark' : 'light';
}

/** The browser-chrome colour of a resolved theme (white for an unknown one). */
export function themeColorOf(resolved: string): string {
  return THEME_COLORS[resolved] || '#ffffff';
}

/** '' for one, 's' for any other count. */
export function plural(n: number): string {
  return n !== 1 ? 's' : '';
}

/** The one-line banner text. */
export function updateSummary(info: DataUpdateInfo): string {
  return info.diverged
    ? `Data repo diverged — ${info.aheadCount} ahead, ${info.behindCount} behind`
    : `${info.behindCount} data update${plural(info.behindCount)} available`;
}

/** The hover text of the banner line: the counts, then the short local and remote commits. */
export function updateTooltip(info: DataUpdateInfo): string {
  const counts = info.diverged
    ? `Data repo has diverged: ${info.aheadCount} commit${plural(info.aheadCount)} ahead, ${info.behindCount} commit${plural(info.behindCount)} behind.`
    : `${info.behindCount} new commit${plural(info.behindCount)} on the remote repository.`;
  return [
    counts,
    info.currentCommit ? `Local:  ${info.currentCommit.slice(0, 8)}` : '',
    info.remoteCommit ? `Remote: ${info.remoteCommit.slice(0, 8)}` : '',
  ].filter(Boolean).join('\n');
}

const UPDATED_OK = 'Updated successfully';

/** True when a pull result line reports success. */
export function pullSucceeded(result: string): boolean {
  return result.startsWith(UPDATED_OK);
}

/** The hover text of the pull result line. */
export function pullResultTitle(result: string): string {
  if (pullSucceeded(result)) return 'Data updated to the latest version. The taxonomy is being reloaded with the new data.';
  // A refusal is not a network problem: it says what to do itself (t/3595, Design).
  if (result.includes('Nothing in your data folder was changed') || result.includes('The update was not applied: git ')) return result;
  return `The update failed. A network problem is a common cause. No sign-in is needed: the data repository is public.\n\nFull error: ${result}`;
}

/** The three-letter badge of a changed file's git status; an unknown status shows as itself. */
export function fileStatusBadge(status: string): string {
  switch (status) {
    case 'M': return 'MOD';
    case 'A': return 'ADD';
    case 'D': return 'DEL';
    default: return status;
  }
}

/** The hover text of the Download button. */
export function downloadTitle(pulling: boolean): string {
  return pulling
    ? 'Downloading updates from GitHub — this may take a minute. The connection is kept alive with periodic heartbeats to prevent timeouts.'
    : 'Download the latest taxonomy data from GitHub. The data repository is public — no GitHub account or credentials are required.';
}

/** The loading bar's width, as a whole percent. */
export function loadingPercent(completed: number, total: number): number {
  return total > 0 ? Math.round((completed / total) * 100) : 0;
}

/** The error field of a system.error record, from anything that was thrown. */
export function errorPayload(err: unknown): { name: string; message: string; stack?: string } {
  const e = err as Error;
  return { name: e.name ?? 'Error', message: String(err), stack: e.stack };
}
