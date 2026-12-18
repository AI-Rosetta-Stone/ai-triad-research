// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1195 (Design t/1195#2/#3), t/1316: what the debate header's More menu holds. Details/Setup and Comments for every reader;
// Diagnostics in both views (PI decision 2026-12-05, t/1319; it was Advanced-only under t/1195); then, under a separator,
// the Export formats (one group) and Share. The comment count shows in Advanced only. t/1322: 'Find in debate' is the last
// item above the separator.

import type { MoreMenuItem } from './DebateMoreMenu';

export interface MoreItemInputs {
  advanced: boolean;
  setupLabel: string;
  onShowSetup?: () => void;
  comments: number;
  commentSidebarOpen: boolean;
  toggleCommentSidebar: () => void;
  diagnosticsEnabled: boolean;
  toggleDiagnostics: () => void;
  /** t/1316: the export formats and the handler; absent = no Export group. */
  exportFormats?: { id: string; label: string }[];
  onExport?: (format: string) => void;
  /** t/1322: opens the find bar; absent = no 'Find in debate' item. */
  onOpenFind?: () => void;
  /** t/1768: Manage terms (admin only: absent otherwise), with the debate's term count. */
  manageTerms?: { count: number; onSelect: () => void };
  /** t/2472: Restore original; absent (the debate has no restore point) = no item. `reason` is the muted line under it. */
  restoreOriginal?: { label: string; reason: string; onSelect: () => void };
  /** t/1316: Share; absent = no Share item. */
  share?: { label: string; title: string; disabled: boolean; onSelect: () => void };
}

const briefLabel = (f: { id: string; label: string }): string => (f.id === 'markdown' ? `${f.label} (brief)` : f.label);

function exportItems(formats: { id: string; label: string }[], onExport: (format: string) => void): MoreMenuItem[] {
  return formats.map((f, n) => ({
    // The Markdown export is the old 'Export brief' (it was the synthesis foot button until t/1367), so the item says so.
    key: `export-${f.id}`, label: briefLabel(f), ariaLabel: `Export as ${briefLabel(f)}`, group: 'Export', title: 'Export debate',
    separatorBefore: n === 0, onSelect: () => onExport(f.id),
  }));
}

/** t/2472: Restore original, with its muted date line; nothing while the debate has no restore point. */
function restoreItems(r: MoreItemInputs['restoreOriginal']): MoreMenuItem[] {
  if (!r) return [];
  return [{ key: 'restore-original', label: r.label, title: 'Bring the debate back to how it was before the first delete', reason: r.reason, onSelect: r.onSelect }];
}

export function buildMoreItems(i: MoreItemInputs): MoreMenuItem[] {
  const items: MoreMenuItem[] = [];
  if (i.onShowSetup) items.push({ key: 'setup', label: i.setupLabel, title: 'View full topic, source, and debate configuration', onSelect: i.onShowSetup });
  if (i.manageTerms) {
    const n = i.manageTerms.count;
    items.push({ key: 'manage-terms', label: n > 0 ? `Manage terms (${n})` : 'Manage terms', title: 'Add, edit or hide the terms of this debate', onSelect: i.manageTerms.onSelect });
  }
  items.push({
    key: 'comments', label: i.advanced ? `Comments (${i.comments})` : 'Comments', active: i.commentSidebarOpen,
    title: i.commentSidebarOpen ? 'Hide comments sidebar' : 'Show comments sidebar', onSelect: i.toggleCommentSidebar,
  });
  items.push({
    key: 'diagnostics', label: i.diagnosticsEnabled ? 'Diagnostics ON' : 'Diagnostics', active: i.diagnosticsEnabled,
    title: i.diagnosticsEnabled ? 'Disable diagnostics mode' : 'Enable diagnostics mode — click entries to inspect', onSelect: i.toggleDiagnostics,
  });
  // t/1322: the in-app find, last item above the separator. No shortcut hint: Ctrl/Cmd+F stays the browser's on the web.
  if (i.onOpenFind) items.push({ key: 'find', label: 'Find in debate', title: 'Search the text of this debate', onSelect: i.onOpenFind });
  items.push(...restoreItems(i.restoreOriginal));
  if (i.onExport && i.exportFormats && i.exportFormats.length > 0) items.push(...exportItems(i.exportFormats, i.onExport));
  if (i.share) items.push({ key: 'share', label: i.share.label, title: i.share.title, disabled: i.share.disabled, separatorBefore: !(i.onExport && i.exportFormats?.length), onSelect: i.share.onSelect });
  return items;
}
