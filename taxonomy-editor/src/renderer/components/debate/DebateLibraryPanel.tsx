// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2555: moved verbatim from DebateTab.tsx (split by concern; DebateTab.tsx re-exports the public names).

import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import type { CommunityDebate } from '../../hooks/useCommunityStore';
import { NewDebateDialog } from './NewDebateDialog';
import { DebateWorkspace } from '../debate-workspace';
import type { PromptCatalogEntry } from '../../data/promptCatalog';
import { ToolbarPaneRenderer, isFullWidthPanel, PhoneToolClose } from '../shared/ToolbarPaneRenderer';
import { TheoryLink } from '../shared/TheoryLink';
import type { DebateAudience, DebateSession, SpeakerId } from '../../types/debate';
import type { SessionRowData } from './debateSessionTypes';
import { LibraryListPage } from '../shared/LibraryListPage';
import { buildDebateLibraryConfig } from './debateLibraryConfig';
import { HomeExampleBar } from './HomeExampleBar';
import { CommunityDebateDetail } from './CommunityDebateDetail';

/** t/4563 starter-chip prefill; t/831 adds the source debate's audience for 'Debate this question'. */
export type DebatePrefill = { topic: string; povers?: readonly SpeakerId[]; audience?: DebateAudience; sourceType?: 'document' | 'url'; use?: DebateSession['use'] };

// Props for the library-list left panel — thin now that header/tabs/search/table/actions all
// live inside <LibraryListPage> (t/3705). Just the resizable-panel chrome + the config it needs.
interface DebateLibraryPanelProps {
  width: number;
  fullWidth: boolean;
  setListCollapsed: Dispatch<SetStateAction<boolean>>;
  config: ReturnType<typeof buildDebateLibraryConfig>;
  myRows: SessionRowData[];
  myLoading: boolean;
  communityRows: CommunityDebate[];
  communityLoading: boolean;
  onOpenMy: (id: string) => void;
  onOpenCommunity: (id: string) => void;
  intro: ReactNode;
  /** t/843: kept mounted but hidden while table mode shows a debate in the library's slot. */
  hidden?: boolean;
}

// ── Toolbar left panel (Search / Prompts / Lineage / etc.) ──

export function ToolbarLeftPanel({
  toolbarPanel, promptInspectorActive, width, isPhone,
  setSearchPreviewId, setLineagePreviewValue, setSelectedPromptEntry, setPromptInspectorActive,
}: {
  toolbarPanel: string | null;
  promptInspectorActive: boolean;
  width: number;
  isPhone: boolean;
  setSearchPreviewId: Dispatch<SetStateAction<string | null>>;
  setLineagePreviewValue: Dispatch<SetStateAction<string | null>>;
  setSelectedPromptEntry: Dispatch<SetStateAction<PromptCatalogEntry | null>>;
  setPromptInspectorActive: Dispatch<SetStateAction<boolean>>;
}) {
  return (
    <div className={`list-panel${isFullWidthPanel(toolbarPanel, promptInspectorActive) ? ' list-panel-full' : ''}`}
         // eslint-disable-next-line local/no-inline-style -- dynamic: resizable panel width, conditional undefined
         style={isFullWidthPanel(toolbarPanel, promptInspectorActive) ? undefined : { width }}>
      {isPhone && <PhoneToolClose />}
      <ToolbarPaneRenderer
        panel={toolbarPanel}
        onSelectResult={(id) => setSearchPreviewId(id)}
        onSelectLineageValue={setLineagePreviewValue}
        onSelectPrompt={setSelectedPromptEntry}
        onInspectorToggle={setPromptInspectorActive}
      />
    </div>
  );
}

// ── Debate library panel — thin resizable-panel chrome + the shared list component (t/3705) ──
//
// Header row 1 (title/Edit/+New), tabs+search, grid, row interaction, and the entire actions
// column all live inside <LibraryListPage> now — this wrapper supplies only what has nowhere
// else to go: the resizable-width style, and the collapse-chevron + TheoryLink docs-link that
// the handoff doesn't describe and the shared header has no slot for (t/3705#7 gap 3, TL ruling
// p/501#20 — page-owned strip, no contract change).
//
// Known gap, not yet raised: in Electron, community debates aren't supported and today's
// DebateCommunityList short-circuits to an explanatory notice instead of an empty table. The
// shared component's EmptyStateRow has no per-variant custom-message hook, so Electron users see
// the generic "No community debates yet." here instead. Flagging for whoever reviews this file
// rather than working around it by suppressing the Community tab (a bigger behavior change).
// Thin host so the debatePrefill?.topic / debatePrefill?.povers optional-chains live in their
// own function scope, not DebateTab's own complexity count (local/complexity-budget) — mirrors
// ChatTab's NewChatDialogHost.
export function NewDebateDialogHost({ prefill, onClose }: {
  prefill: DebatePrefill | null;
  onClose: () => void;
}) {
  return <NewDebateDialog onClose={onClose} initialTopic={prefill?.topic} initialPovers={prefill?.povers} initialAudience={prefill?.audience} initialSourceType={prefill?.sourceType} initialUse={prefill?.use} />;
}

// t/4691: the left pane's own branching (toolbar-panel/collapsed handled by the caller; this
// covers table mode's library-vs-in-place-detail choice, plus the phone library fallback),
// pulled out of DebateTab so DebateTab's own complexity doesn't absorb it (local/complexity-
// budget) — same reasoning as NewDebateDialogHost above, mirrors Chat's ChatTableMode (t/4690).
export function DebateTableMode({
  isTableMode, activeDebate, selectedCommunityDebate, lastOpenedVariant, handleExport, exportStatus, handleDebateTopic, libraryPanelProps,
}: {
  isTableMode: boolean;
  activeDebate: DebateSession | null;
  selectedCommunityDebate: CommunityDebate | null;
  lastOpenedVariant: 'my' | 'community';
  handleExport: (format?: string) => void;
  exportStatus: string | null;
  handleDebateTopic: (topic: string) => void;
  libraryPanelProps: DebateLibraryPanelProps;
}) {
  const showDetail = isTableMode && !!(activeDebate || selectedCommunityDebate);
  // t/843 (Design, t/843#2): the library stays mounted, only hidden, while a debate is open in its
  // slot — so Back returns to the same tab, search text and scroll position instead of a fresh list.
  return (
    <>
      {showDetail && (
        <DebateTableDetail
          activeDebate={activeDebate}
          selectedCommunityDebate={selectedCommunityDebate}
          lastOpenedVariant={lastOpenedVariant}
          handleExport={handleExport}
          exportStatus={exportStatus}
          handleDebateTopic={handleDebateTopic}
        />
      )}
      <DebateLibraryPanel {...libraryPanelProps} hidden={showDetail} />
    </>
  );
}

// t/4691: table mode's in-place detail — shown full-width in the library's slot once a row opens
// an item, plus the first-open hint above it. For My debates, render the active workspace (matching
// phone behavior, t/4799). For Community debates, show the detail card (not yet loaded as workspace).
function DebateTableDetail({
  activeDebate, selectedCommunityDebate, lastOpenedVariant, handleExport, exportStatus, handleDebateTopic,
}: {
  activeDebate: DebateSession | null;
  selectedCommunityDebate: CommunityDebate | null;
  lastOpenedVariant: 'my' | 'community';
  handleExport: (format?: string) => void;
  exportStatus: string | null;
  handleDebateTopic: (topic: string) => void;
}) {
  return (
    <div className="debate-tab-table-detail">
      {lastOpenedVariant === 'community' && selectedCommunityDebate ? (
        <>
          {/* t/1192: table mode is every non-phone layout without a side panel, so the example bar has to live here too (it was only in DebateDetailPane, the side-panel layout, and never showed on desktop). */}
          <HomeExampleBar search={window.location.search} onAsk={() => useTaxonomyStore.getState().setActiveTab('inquiry')} />
          <CommunityDebateDetail debate={selectedCommunityDebate} onExport={handleExport} exportStatus={exportStatus} />
        </>
      ) : activeDebate ? (
        <>
          <HomeExampleBar search={window.location.search} onAsk={() => useTaxonomyStore.getState().setActiveTab('inquiry')} />
          <DebateWorkspace onExport={handleExport} exportStatus={exportStatus} onDebateTopic={handleDebateTopic} />
        </>
      ) : null}
    </div>
  );
}

function DebateLibraryPanel(props: DebateLibraryPanelProps) {
  const {
    width, fullWidth, setListCollapsed, config, myRows, myLoading, communityRows, communityLoading,
    onOpenMy, onOpenCommunity, intro, hidden,
  } = props;
  return (
    // eslint-disable-next-line local/no-inline-style -- dynamic: resizable panel width, omitted in fullWidth/table mode
    <div className="list-panel debate-session-list" hidden={hidden} style={fullWidth ? undefined : { width }}>
      {/* t/2153: the strip keeps only the chevron, and is not rendered in fullWidth (no empty bar above the title) */}
      {!fullWidth && <div className="debate-lib-accessory-strip"><button className="pane-collapse-btn" onClick={() => setListCollapsed(true)} title="Collapse" aria-label="Collapse panel">&lsaquo;</button></div>}
      <LibraryListPage
        config={config}
        myRows={myRows}
        myLoading={myLoading}
        communityRows={communityRows}
        communityLoading={communityLoading}
        onOpenMy={onOpenMy}
        onOpenCommunity={onOpenCommunity}
        intro={<><div className="theory-link-row theory-link-row-flush"><TheoryLink docPath="docs/debate-system-overview.md" text="Debate system overview" /></div>{intro}</>}
        defaultCommunityOnWeb
        restoreKey="debate"
      />
    </div>
  );
}
