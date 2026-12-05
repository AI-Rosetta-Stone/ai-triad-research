// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1195 (Design t/1195#2/#3): what the debate header's More menu holds. Details/Setup and Comments for every reader;
// Diagnostics only in the Advanced view, and not rendered at all in Simple. The comment count shows in Advanced only.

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
}

export function buildMoreItems(i: MoreItemInputs): MoreMenuItem[] {
  const items: MoreMenuItem[] = [];
  if (i.onShowSetup) items.push({ key: 'setup', label: i.setupLabel, title: 'View full topic, source, and debate configuration', onSelect: i.onShowSetup });
  items.push({
    key: 'comments', label: i.advanced ? `Comments (${i.comments})` : 'Comments', active: i.commentSidebarOpen,
    title: i.commentSidebarOpen ? 'Hide comments sidebar' : 'Show comments sidebar', onSelect: i.toggleCommentSidebar,
  });
  if (i.advanced) {
    items.push({
      key: 'diagnostics', label: i.diagnosticsEnabled ? 'Diagnostics ON' : 'Diagnostics', active: i.diagnosticsEnabled,
      title: i.diagnosticsEnabled ? 'Disable diagnostics mode' : 'Enable diagnostics mode — click entries to inspect', onSelect: i.toggleDiagnostics,
    });
  }
  return items;
}
