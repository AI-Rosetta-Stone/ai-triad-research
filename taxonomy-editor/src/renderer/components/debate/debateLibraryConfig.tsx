// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Debates' config object for the shared LibraryListPage (t/3705, parent t/3702). Pure config +
// pure helper functions only — DebateTab.tsx wires this into <LibraryListPage>.
//
// Status-token mapping and column set are per TL/Design rulings on t/3705 (#2, #3, #4):
// the old DebateTable's 7 phases collapse to 5 status tokens; `cancelled` is a distinct token
// (hollow ring + literal "CANCELLED" label text, not a struck-through "CLOSED" — strikethrough
// decoration alone isn't reliably announced by screen readers, so the accessible name must carry it).

import type {
  LibraryColumn,
  LibraryEditModeAction,
  LibraryListPageConfig,
  LibraryRowEditAction,
  LibraryVariant,
} from '../shared/LibraryListPage.types';
import type { SessionRowData } from './debateSessionTypes';
import { isCommunityDebate } from '../../lib/isCommunityDebate';
import type { PovKey } from '../../../../../lib/oped/types';
import type { CommunityDebate } from '../../hooks/useCommunityStore';
import { filterCommunityDebates } from './communityFilter';
import { matchesDebateId } from './debateIdMatch';
import { OpEdCampTags } from '../opeds/OpEdCampTags';
import { useDesktopOrWebAdmin } from '../../hooks/useDesktopOrWebAdmin';
import './debateLibraryConfig.css';
import { useSyncExternalStore } from 'react';
import { isRunning, subscribeRunning } from '../../navigation/runningSignal';
import type { DraftListSummary } from '@lib/debate/draftTest/listSummary';
import { draftListStatus } from './draftListStatus';

type DebateRow = SessionRowData | CommunityDebate;

// ──────────────────────────────────────────────
// Status tokens (t/3705#3, t/3705#4 — authoritative, no placeholder)
// ──────────────────────────────────────────────

export type DebateStatusToken = 'setup' | 'opening' | 'active' | 'closed' | 'cancelled';

const PHASE_TO_STATUS_TOKEN: Record<string, DebateStatusToken> = {
  setup: 'setup',
  clarification: 'setup',
  'edit-claims': 'setup',
  opening: 'opening',
  debate: 'active',
  closed: 'closed',
  cancelled: 'cancelled',
};

/** Exported for testing — the 7-phase → 5-token collapse is the one piece of business logic
 *  in this file that isn't a straight pass-through, so it gets its own coverage. */
export function debatePhaseToStatusToken(phase: string | undefined): DebateStatusToken | null {
  if (!phase) return null;
  return PHASE_TO_STATUS_TOKEN[phase] ?? null;
}

const STATUS_LABEL: Record<DebateStatusToken, string> = {
  setup: 'Setup',
  opening: 'Opening',
  active: 'Active',
  closed: 'Closed',
  cancelled: 'Cancelled', // accessible name — the word carries the meaning, strikethrough is CSS-only decoration
};

/** t/4678/t/4683: true for a My-tab row that came from Ask a Question. Community debates don't
 *  carry `origin_mode` (not in scope, t/4678), so this is also the row-shape guard. */
function isInquiryRow(row: DebateRow): boolean {
  return 'origin_mode' in row && row.origin_mode === 'inquiry';
}

/** t/1306 (Design, the human): the Status column is gone; a My-tab debate that is still running shows a small 'In progress'
 *  badge in the Motion cell, and a cancelled one a quiet 'Cancelled' badge. A closed debate shows nothing. The 'Question' pill
 *  (t/4683, TL ruling p/501#62) now sits here too, before the run badge, for rows from Ask a Question. Real text, never colour alone. */
export function renderDebateBadges(row: DebateRow): import('react').ReactNode {
  if ('draft' in row && row.draft) return <DraftBadge id={row.id} draft={row.draft} phase={row.phase} />;
  const token = debatePhaseToStatusToken(row.phase);
  const question = isInquiryRow(row) ? <span className="debate-lib-question-badge">Question</span> : null;
  const running = token === 'setup' || token === 'opening' || token === 'active';
  const state = running ? 'active' : token === 'cancelled' ? 'cancelled' : null;
  if (!question && !state) return null;
  return (
    <>
      {question}
      {state && (
        <span className={`debate-lib-status debate-lib-status--${state}`}>
          <span className="debate-lib-status-dot" aria-hidden="true" />
          {running ? 'In progress' : STATUS_LABEL.cancelled}
        </span>
      )}
    </>
  );
}

/** Whether a run of this debate is going on now, kept current while the list is on screen. */
function useRunLive(id: string): boolean {
  const live = () => isRunning('debate', id);
  return useSyncExternalStore(subscribeRunning, live, live);
}

/** t/4021: a draft test's own status, from what has been read and decided rather than the debate's phase. */
function DraftBadge({ id, draft, phase }: { id: string; draft: DraftListSummary; phase: string }) {
  const live = useRunLive(id);
  const cancelled = debatePhaseToStatusToken(phase) === 'cancelled';
  const { tone, label } = draftListStatus(draft, live);
  const look = { live: 'active', finished: 'closed', neutral: 'neutral' }[tone];
  return (
    <span className={`debate-lib-status debate-lib-status--${cancelled ? 'cancelled' : look}`}>
      <span className="debate-lib-status-dot" aria-hidden="true" />
      {cancelled ? STATUS_LABEL.cancelled : label}
    </span>
  );
}

function DraftDetail({ id, draft }: { id: string; draft: DraftListSummary }) {
  const { detail } = draftListStatus(draft, useRunLive(id));
  return detail ? <span className="debate-lib-draft-detail">{detail}</span> : <span className="lib-empty-value">—</span>;
}

// ──────────────────────────────────────────────
// Date formatting — MMM DD, HH:mm, tabular numerals, nowrap (spec "Details easy to miss")
// ──────────────────────────────────────────────

/** t/2455 (Design t/2455#2): the Date cell is two lines, date over time. `day` is `Dec 10`, with the year only when it is not the current year (`Dec 10, 2025`: a year-less date is ambiguous in an old list); `time` is the locale's short time with no leading zero (`7:53 PM`); `full` is the whole local date and time, for the cell's title. */
export function debateDateParts(iso: string, now: Date = new Date()): { day: string; time: string; full: string } {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === now.getFullYear();
  return {
    day: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }),
    time: d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    full: d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
  };
}

/** The one-line form (`Dec 10, 7:53 PM`), for places that cannot show two lines. */
export function formatDebateDate(iso: string): string {
  const { day, time } = debateDateParts(iso);
  return `${day}, ${time}`;
}

/** Two lines on desktop (CSS stacks them); on phone the CSS puts them on one line as `Dec 10 · 7:53 PM` (the same markup).
 *  Without `showTime` only the date shows (t/3753); the hover text keeps the full date and time. */
export function renderDebateDate(iso: string | undefined, showTime = true): import('react').ReactNode {
  if (!iso) return <span className="lib-empty-value">—</span>;
  const { day, time, full } = debateDateParts(iso);
  return (
    <span className="debate-lib-date" title={full}>
      <span className="debate-lib-date-day">{day}</span>
      {showTime && <span className="debate-lib-date-time">{time}</span>}
    </span>
  );
}

/** t/3753 (PI): the time is for admins only; the desktop's person counts as one (t/3569). */
function DebateDateCell({ iso }: { iso: string | undefined }) {
  return <>{renderDebateDate(iso, useDesktopOrWebAdmin())}</>;
}

// ──────────────────────────────────────────────
// Title — defensive against the t/2334 object-shape title corruption (see DebateTable.tsx)
// ──────────────────────────────────────────────

export function debateSafeTitle(row: DebateRow): string {
  const raw: unknown = row.title;
  if (typeof raw === 'string') return raw;
  return (raw as { final?: string; original?: string } | undefined)?.final
    ?? (raw as { final?: string; original?: string } | undefined)?.original
    ?? 'Untitled';
}

// ──────────────────────────────────────────────
// Filter — title + topic_text + id/id prefix/debate URL (My, t/2053), delegates to the existing community filter (Community)
// ──────────────────────────────────────────────

export function filterDebateRows(
  rows: DebateRow[],
  query: string,
  variant: LibraryVariant,
): DebateRow[] {
  if (variant === 'community') {
    return filterCommunityDebates(rows as CommunityDebate[], query);
  }
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return (rows as SessionRowData[]).filter(s =>
    debateSafeTitle(s).toLowerCase().includes(q)
    || (s.topic_text && s.topic_text.toLowerCase().includes(q))
    || matchesDebateId([s.id], query)
  );
}

// ──────────────────────────────────────────────
// Second line — Community: "by <author>"; My: "From Ask a Question" for inquiry rows (t/4678/
// t/4683), otherwise none
// ──────────────────────────────────────────────

export function debateSecondaryLine(row: DebateRow, variant: LibraryVariant): string | null {
  if (variant === 'community') return null; // t/2520 (PI): no 'by <contributor>' line on a list row
  return isInquiryRow(row) ? 'From Ask a Question' : null;
}

// ──────────────────────────────────────────────
// Columns — Turns (centred) · Model · Date, all sortable. t/1306: Status is no longer a column (see renderDebateBadges).
// ──────────────────────────────────────────────

function localeCompare(a: string, b: string): number {
  return (a ?? '').localeCompare(b ?? '');
}

/** t/1306 slice 2e: the camps that spoke, as the Op-Ed Studies tags (same component and colours), in the fixed order acc, saf, skp.
 *  A row whose payload has no `camps` (a stale index entry) shows nothing: no guess, no dash. The tags carry their full name. */
export function renderDebateCamps(row: DebateRow): import('react').ReactNode {
  const camps = row.camps;
  if (!camps || camps.length === 0) return null;
  return <OpEdCampTags camps={camps as unknown as PovKey[]} about />; // OpEdCampTags resolves the short ids as well (povResolve)
}

/** The column ships only once the list payload carries camps at all: no empty CAMP column before then (Design t/1306#3). */
export function debatePayloadCarriesCamps(rows: DebateRow[]): boolean {
  return rows.some(r => r.camps !== undefined);
}

export const DEBATE_COLUMNS: LibraryColumn<SessionRowData, CommunityDebate>[] = [
  {
    key: 'camp',
    header: 'Camp',
    width: '160px',
    phone: 'meta',
    visibleWhen: (rows) => debatePayloadCarriesCamps(rows as DebateRow[]),
    render: (row) => renderDebateCamps(row as DebateRow),
  },
  {
    key: 'turns',
    header: 'Turns',
    width: '9rem', // t/4022 (Design): a draft test's detail takes two lines at most; in rem like the Date column (t/3754)
    align: 'center',
    sortable: true,
    phone: 'meta',
    compare: (a, b) => (a.turn_count ?? 0) - (b.turn_count ?? 0),
    render: (row) => {
      const mine = row as DebateRow;
      if ('draft' in mine && mine.draft) return <DraftDetail id={mine.id} draft={mine.draft} />;
      return row.turn_count != null ? row.turn_count : <span className="lib-empty-value">—</span>;
    },
  },
  {
    key: 'model',
    header: 'Model',
    width: '170px',
    sortable: true,
    advancedOnly: true, // t/1183: Simple view hides the Model column
    compare: (a, b) => localeCompare(a.model ?? '', b.model ?? ''),
    render: (row) => (
      <span className="lib-model" title={row.model}>
        {row.model || <span className="lib-empty-value">—</span>}
      </span>
    ),
  },
  {
    key: 'date',
    header: 'Date',
    width: '7rem', // t/2455 (Design said 5.5rem; 'Dec 10, 2025' with the year is 105px at 16px: 6.5rem still overflowed by a pixel, found in the capture): two lines (date over time) in rem, so it scales with the text size; the old 110px held 'Dec 10, 07:53 PM' on one line and overflowed
    sortable: true,
    phone: 'meta',
    compare: (a, b) => new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime(),
    render: (row) => <DebateDateCell iso={row.updated_at} />,
  },
];

// ──────────────────────────────────────────────
// Config builder — DebateTab supplies live handlers/state; everything above is pure
// ──────────────────────────────────────────────

export interface DebateLibraryConfigDeps {
  onNew?: () => void;
  editModeActive: boolean;
  onEditModeEnter: () => void;
  onEditModeExit: () => void;
  editModeActions: LibraryEditModeAction[];
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  /** Per-row edit affordances — rename + reorder, preserved per t/3705#2 ruling. */
  rowActions: (row: SessionRowData) => LibraryRowEditAction[];
  onRename: (id: string, newTitle: string) => void;
  renamingId: string | null;
  setRenamingId: (id: string | null) => void;
  onExportMy: (row: SessionRowData, format: string) => void;
  onExportCommunity: (row: CommunityDebate, format: string) => void;
  onShare: (row: SessionRowData) => unknown;
  /** t/1741: My debates have a saved custom order (Reset Order); when set, that order stands instead of newest first. */
  hasCustomOrder?: boolean;
  onCopy: (row: CommunityDebate) => void;
  showCopy: (row: CommunityDebate) => boolean;
  /** Admin-only Community rename/delete (t/4898, Design t/4898#4) — LibraryListPage renders the
   *  ✎/✕ itself, gated on useIsAdmin(); the page just supplies the calls. */
  adminRename?: (row: CommunityDebate, title: string) => void;
  adminDelete?: (row: CommunityDebate, reason?: string) => void | Promise<unknown>;
  /** Brief export (t/2805) — not a file format, so it rides `extraExportMenuItems` (t/3705#6,
   *  landed 11a51d02) rather than `exportFormats`. `briefWebOnly` mirrors today's desktop-disabled
   *  treatment: item stays visible with a web-app-only label instead of disappearing. */
  onBrief: (row: SessionRowData | CommunityDebate) => void;
  briefWebOnly: boolean;
}

export function buildDebateLibraryConfig(deps: DebateLibraryConfigDeps): LibraryListPageConfig<SessionRowData, CommunityDebate> {
  return {
    title: 'Debates',
    newLabel: '+ New Debate',
    onNew: deps.onNew,
    showEdit: true,
    // Confirmed via debateStore.ts (listDebateSessions/loadDebateSession/saveDebateSession/
    // deleteDebateSession all branch on isAnonymousUser() and route to anonymousSessionStore) —
    // anon sessions get full CRUD on their own debates, not an empty read path. My tab stays
    // visible for anon users (t/3705#7 gap 1, t/3703#8, p/501#22-23).
    anonymousHasMyContent: true,
    editMode: {
      active: deps.editModeActive,
      onEnter: deps.onEditModeEnter,
      onExit: deps.onEditModeExit,
      actions: deps.editModeActions,
      selectedIds: deps.selectedIds,
      onToggleSelect: deps.onToggleSelect,
      rowActions: deps.rowActions,
    },
    columns: DEBATE_COLUMNS,
    titleHeader: 'Motion',
    titleSortable: true,
    titleResizable: { min: 200, max: 900 },
    getTitle: (row) => debateSafeTitle(row as DebateRow),
    defaultSortKey: (variant) => (variant === 'my' && deps.hasCustomOrder ? undefined : 'date'), // t/1741: newest first until a column sort is set
    onRename: deps.onRename,
    renamingId: deps.renamingId,
    setRenamingId: deps.setRenamingId,
    secondaryLine: (row, variant) => debateSecondaryLine(row as DebateRow, variant),
    titleBadge: (row, variant) => (variant === 'my' ? renderDebateBadges(row as DebateRow) : null), // t/1306: the run state lives in the Motion cell
    // t/2053 (Design p/25#1100): one wording for both lists; the empty My list still says 'No debates yet.' (myEmptyLabel).
    searchPlaceholderMy: 'Search or paste a debate ID',
    searchPlaceholderCommunity: 'Search or paste a debate ID',
    myEmptyLabel: 'debates',
    filter: (rows, query, variant) => filterDebateRows(rows as DebateRow[], query, variant),
    exportFormats: [
      { key: 'pdf', label: 'PDF' },
      { key: 'json', label: 'JSON' },
      { key: 'markdown', label: 'Markdown' },
    ],
    onExportMy: deps.onExportMy,
    onExportCommunity: deps.onExportCommunity,
    extraExportMenuItems: (row) => [{
      label: deps.briefWebOnly ? 'Brief… (web app)' : 'Brief…',
      onClick: () => deps.onBrief(row),
      disabled: deps.briefWebOnly,
    }],
    onShare: deps.onShare,
    submitOwnDialog: true, // t/3055
    submitToCommunity: true, // t/1745: the row action SUBMITS to the community: confirm, one toast, guest state (LibrarySubmitToCommunity.tsx)
    submitNoun: 'debate',
    canSubmitToCommunity: row => !isCommunityDebate({ community_metadata: row.community, copied_from_community: row.copied_from_community }), // t/2467
    onCopy: deps.onCopy,
    showCopy: deps.showCopy,
    adminRename: deps.adminRename,
    adminDelete: deps.adminDelete,
    // t/4689: ⧉ / Ctrl-Cmd/middle-click open-in-new-window. canOpenInNewWindow allows this on
    // both web and Electron for debate (it has a popout window type, unlike opeds/inquiry).
    itemPlace: row => ({ tool: 'debate', id: row.id, path: `/debate/${row.id}` }),
  };
}
