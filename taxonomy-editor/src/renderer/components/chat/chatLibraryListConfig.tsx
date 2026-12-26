// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Chats' config for the shared LibraryListPage (t/3704, parent t/3702; contract from t/3703).
// Per the ticket: Chat supplies config only — title, "+ New Chat", no Edit button, the column
// set, and the data source/handlers. Header, tabs, search, row interaction, and the entire
// actions column (Export ▾ / Share / Copy / toast) come from LibraryListPage itself.

import type { LibraryListPageConfig, LibraryVariant, LibraryEditModeAction } from '../shared/LibraryListPage.types';
import type { ChatSessionSummary, ChatMode } from '../../types/chat';
import type { CommunityChat } from '../../hooks/useCommunityStore';
import { resolveCampKey } from '../opeds/povResolve';
import { OpEdCampTags } from '../opeds/OpEdCampTags';
import { PerspectiveChip } from '../debate-workspace/PerspectiveCard';
import { getPerspectiveProfile, type PerspectiveCamp } from '@lib/electron-shared/perspectiveProfiles';
import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { useTopic } from '../../topic/TopicProvider';

const MODE_LABELS: Record<ChatMode, string> = {
  brainstorm: 'Brainstorm',
  inform: 'Inform',
  decide: 'Decide',
};

/** t/4718, t/1307, t/1399: the camp tag (ACC / SAF / SKP, same component and colours as the Op-Ed Studies table),
 *  now a PerspectiveChip: pressing it opens the 'About this perspective' card and does not open the chat row.
 *  `pover` lives on `ChatSessionSummary` (My) and, since t/4721, on `CommunityChat` too — both optional, so a
 *  missing/unresolvable value (old rows) renders no tag rather than an empty one. The full camp name stays as the
 *  tag's title and accessible name (PovShortLabel).
 *  Quality (#8465 on t/3098): the chip's guard is AI-only — the chip's two renderers know only the three AI camps,
 *  so a `pover` that is a camp of a non-AI topic (NewChatDialog defaults `pover` to the topic's first camp
 *  tab) would draw an empty chip whose card throws when pressed. Draw only when both renderers can render it;
 *  the PerspectiveChip wrapper stays AI-only — its card is the AI camp's About card (t/2757). Off the built-in
 *  topic the row draws the topic's own camp tag instead (t/3464, OpEdCampTags TopicTag from #8837).
 */
export function rowCampChip(row: ChatSessionSummary | CommunityChat, variant: LibraryVariant) {
  return <RowCampChip row={row} variant={variant} />;
}

function RowCampChip({ row, variant }: { row: ChatSessionSummary | CommunityChat; variant: LibraryVariant }) {
  const pover = variant === 'my' ? (row as ChatSessionSummary).pover : (row as CommunityChat).pover;
  const topic = useTopic();
  // t/3464: off the built-in AI topic, OpEdCampTags draws the open topic's own camps itself (its
  // TopicTag, t/3348/#8837) — draw the bare tags with no PerspectiveChip wrapper: the chip's card
  // is the AI camp's About card, which is wrong for a pack topic's camp. A pover that is not a camp
  // of the topic on screen draws nothing, as before.
  if (!pover) return null;
  if (!isBuiltinTopic(topic)) {
    const known = topic.campByKey(pover) ?? topic.campByPrefix(pover);
    return known ? <OpEdCampTags camps={[pover]} /> : null;
  }
  // Quality (#8465 on t/3098): on the AI topic draw the chip only when its renderers can render
  // this pover — OpEdCampTags needs resolveCampKey to produce a tag label, PerspectiveCard needs a
  // perspective profile for the card on press. An unresolvable pover (old rows) draws no chip rather
  // than an empty one that throws when pressed.
  if (!resolveCampKey(pover) || !getPerspectiveProfile(pover as PerspectiveCamp)) return null;
  return <PerspectiveChip camp={pover as PerspectiveCamp} className="perspective-chip--plain"><OpEdCampTags camps={[pover]} /></PerspectiveChip>;
}

/** Spec: "MMM DD, HH:mm" (e.g. "Aug 16, 10:48") — exact format, not locale-dependent. */
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatUpdated(iso: string): string {
  const d = new Date(iso);
  const month = MONTH_ABBR[d.getMonth()];
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${month} ${day}, ${hh}:${mm}`;
}

function rowMode(row: ChatSessionSummary | CommunityChat, variant: LibraryVariant): string {
  const mode = variant === 'my' ? (row as ChatSessionSummary).mode : (row as CommunityChat).mode;
  return mode ? (MODE_LABELS[mode as ChatMode] ?? mode) : '—';
}

function rowModel(row: ChatSessionSummary | CommunityChat, variant: LibraryVariant) {
  const model = variant === 'my' ? (row as ChatSessionSummary).chat_model : (row as CommunityChat).model;
  if (!model) return <span className="lib-empty-value">—</span>;
  // .lib-model: one line, ellipsis only on overflow (spec §2) — shared class, t/3702#11 F2.
  return <span className="lib-model" title={model}>{model}</span>;
}

export interface ChatLibraryListDeps {
  onRename: (id: string, newTitle: string) => void;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  onNew: () => void;
  onExportMy: (id: string, format: string) => void;
  onExportCommunity: (id: string, format: string) => void;
  /** t/1745: returns the promise and lets a failure throw (the shell confirms first, then toasts the result). */
  onShare: (session: ChatSessionSummary) => void | Promise<void>;
  onCopy: (chat: CommunityChat) => void;
  // t/4896: table-view delete, My rows only (edit mode never applies to Community — same
  // restriction Debates/Op-Eds already follow).
  editModeActive: boolean;
  onEditModeEnter: () => void;
  onEditModeExit: () => void;
  editModeActions: LibraryEditModeAction[];
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  /** Admin-only Community rename/delete (t/4898, Design t/4898#4) — LibraryListPage renders the
   *  ✎/✕ itself, gated on useIsAdmin(); the page just supplies the calls. */
  adminRename?: (row: CommunityChat, title: string) => void;
  /** Returns the delete's promise, rejecting on failure, so bulk admin-delete can report it (t/51). */
  adminDelete?: (row: CommunityChat, reason?: string) => void | Promise<unknown>;
}

export function buildChatLibraryListConfig(
  deps: ChatLibraryListDeps,
): LibraryListPageConfig<ChatSessionSummary, CommunityChat> {
  return {
    title: 'Chats',
    newLabel: '+ New Chat',
    onNew: deps.onNew,
    showEdit: true,
    editMode: {
      active: deps.editModeActive,
      onEnter: deps.onEditModeEnter,
      onExit: deps.onEditModeExit,
      actions: deps.editModeActions,
      selectedIds: deps.selectedIds,
      onToggleSelect: deps.onToggleSelect,
      // No per-row rowActions — rename stays on the existing double-click-title flow, unaffected
      // by edit mode (t/4896, unlike Debates' rename+reorder-in-edit-mode).
    },

    // t/3703#8: anon sessions can save/delete their own ephemeral chats (accessControl.ts
    // isAnonUserContentRoute allows anon POST/PUT/DELETE on /api/chats*) — same shape as Op-Eds,
    // so the My tab isn't a dead tab for anonymous users.
    anonymousHasMyContent: true,

    columns: [
      {
        // t/4824: moved out of the title line into its own column (was `titleBadge` since t/4718).
        key: 'camp',
        header: 'Camp',
        width: '90px',
        phone: 'meta',
        render: rowCampChip,
      },
      {
        key: 'mode',
        header: 'Mode',
        width: '100px',
        render: rowMode,
      },
      {
        key: 'model',
        header: 'Model',
        width: '150px',
        advancedOnly: true, // t/1184: Simple view hides the Model column
        render: rowModel,
      },
      {
        key: 'updated',
        header: 'Updated',
        width: '110px',
        sortable: true,
        // .lib-date: tabular numerals + nowrap, matching Op-Eds' date column (never truncated).
        render: (row) => <span className="lib-date">{formatUpdated(row.updated_at)}</span>,
        compare: (a, b) => new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime(),
      },
    ],

    titleHeader: 'Title',
    titleSortable: true,
    titleOneLine: true, // t/2534, t/2492#2: one line, so a short title arriving does not change the row height (same opt-in as Op-Eds, OpEdTab.tsx)
    // t/2534: the row shows the short title; until it lands (or on old rows) today's text, which the cell cuts to one line.
    // The full topic (`title`) is the cell tooltip. No badge for ai-drafted / fallback (Design, t/2492#2).
    getTitle: (row) => row.short_title || row.title,
    getTitleTooltip: (row) => row.title,
    defaultSortKey: () => 'updated', // t/1741: newest first until a column sort is set

    onRename: deps.onRename,
    renamingId: deps.renamingId,
    setRenamingId: deps.setRenamingId,

    // t/2521 (PI, t/2520): no second line. The Community list's "by <contributor>" is gone (contributor data stays on the item and the detail page),
    // and Chats has no Op-Eds-style "N voices" line either. LibraryListPage leaves no gap for a row with no second line.
    secondaryLine: () => null,

    searchPlaceholderMy: 'Search chats…',
    searchPlaceholderCommunity: 'Search chats from the community…',
    filter: (rows, query, _variant) => {
      const q = query.trim().toLowerCase();
      if (!q) return rows;
      return rows.filter((r) => (r.title ?? '').toLowerCase().includes(q) || (r.short_title ?? '').toLowerCase().includes(q));
    },

    // Chat export already supports pdf/json/markdown/text (ChatExportDropdown) — spec says
    // "keep whatever formats the backend already supports," not force Markdown/PDF/Word.
    exportFormats: [
      { key: 'markdown', label: 'Markdown' },
      { key: 'pdf', label: 'PDF' },
      { key: 'json', label: 'JSON' },
      { key: 'text', label: 'Text' },
    ],
    onExportMy: (row, format) => deps.onExportMy(row.id, format),
    onExportCommunity: (row, format) => deps.onExportCommunity(row.id, format),
    onShare: deps.onShare,
    submitToCommunity: true, // t/1745: the row action SUBMITS to the community: confirm, one toast, guest state (LibrarySubmitToCommunity.tsx)
    submitNoun: 'chat',
    onCopy: deps.onCopy,
    adminRename: deps.adminRename,
    adminDelete: deps.adminDelete,

    // t/4689: ⧉ / Ctrl-Cmd/middle-click open-in-new-window. Path matches placeOf.ts's chat route.
    itemPlace: (row) => ({ tool: 'chat', id: row.id, path: `/chat/${row.id}` }),
  };
}
