// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { SourceNotice } from '../sourceMark/SourceMark';
import { useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from 'react';
import { PossiblyRelatedTab } from './PossiblyRelatedTab'; // t/2513
import { usePossiblyRelated, listedCount, type PossiblyRelated } from './usePossiblyRelated';
import { useDefaultToPossiblyRelated, possiblyRelatedIsDefault } from './usePossiblyRelatedDefault';
import { useActiveTabInView } from './useActiveTabInView';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { Pov, PovNode, Category, TabId, PovTaxonomyFile, SituationsFile, EdgesFile } from '../../types/taxonomy';
import { getLabelForIssueType, getDefinitionForIssueType } from '@lib/schema/issueTypes';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useTopic } from '../../topic/TopicProvider';
import { campFiles, campKeysOf } from '../../hooks/useTaxonomyStore/campFiles';
import type { AggregatedCrux } from '../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useAuthStatus, type AuthInfo } from '../../hooks/useAuthStatus';
import { countDanglingReferences, formatDanglingWarning } from '../../utils/danglingReferences';
import { DeleteConfirmDialog } from '../shared/DeleteConfirmDialog';
import { DescriptionSection, AdvancedDescriptionToolbar, type DescriptionMention } from './NodeDescriptionSection';
import { triggerPovNodeRegeneration, isRegenerateDisabled, isProtectedPlainDescription } from '../../utils/regeneratePlainDescription';
import { TypeaheadSelect } from '../shared/TypeaheadSelect';
import { FieldHelp } from '../shared/FieldHelp';
import { TheoryLink } from '../shared/TheoryLink';
import { LinkedChip } from '../shared/LinkedChip';
import { GraphAttributesPanel } from './GraphAttributesPanel';
import { NodeDetailRelatedTab } from './NodeDetailRelatedTab';
import { researchPrompt } from '../../prompts/research';
import { SourcesPanel } from '../policy/SourcesPanel';
import { PhrasesPanel } from '../policy/PhrasesPanel';
import { FactsPanel, getFactCount, preloadFactsIndex } from '../analysis/FactsPanel';
import type { SourceFact } from '../analysis/FactsPanel';
import type { SourceDocumentResolution } from '../../bridge/types';
import { SourceSignInPrompt } from '../shared/SourceSignInPrompt';
import { ConflictsPanel, conflictsForNode } from '../conflict';
import { NodeEditHistory } from './NodeEditHistory';
import { PovTagEditor } from './PovTagEditor';
import { useCanEditPovTags } from '../../hooks/useCanEditPovTags';
import { useIsAdmin } from '../../hooks/useIsAdmin';
import { useReadOnlyUnlessCanWrite } from '../../hooks/useCanWrite';
import { PovMoveTagNotice } from './PovMoveTagNotice';
import { nodeTypeFromIdIn, nodePovFromIdIn } from '@lib/debate/nodeIdUtils';
import { POV_KEYS } from '@lib/debate/types';
import { api } from '@bridge';
import { useContainerMentionKit } from '../shared/MentionField';
import { reconstructNodeContainer } from '../shared/mentionText';
import { EditConflictBadge, type NodeConflict } from '../conflict/edit-conflicts';
import { useDescriptionMode, resolveDescription } from '../shared/DescriptionToggle';
import { usePreferencesStore, type NodeDetailTabGroup } from '../../store/preferencesStore';
import { OverflowMenu } from '../shared/OverflowMenu';
import { buildOverflowEntries, buildReadOnlyOverflowEntries, type MoveTarget, type RelocatedMenuItems } from './NodeDetailOverflowMenu';
import { InlineEditTitle } from '../shared/InlineEditTitle';
import { NodeStatusBadge } from './DebateTestedChip';
import { EvidenceGraphSection } from './EvidenceGraphSection';
import { DebateTestedDrilldown } from './DebateTestedDrilldown';
import { NodeDetailSteelmanTab } from './NodeDetailSteelmanTab';
import { NodeDetailLineageTab, sortedLineageLabels } from './NodeDetailLineageTab';
import './NodeDetail.css';

interface NodeDetailProps {
  pov: Pov;
  node: PovNode;
  readOnly?: boolean;
  onPin?: () => void;
  onSimilarSearch?: () => void;
  onRelated?: () => void;
  /** Opens the camp Soul Document dialog (t/2827) — rendered in the header icon row, Advanced-view only.
   *  Gets the node's pov_tags, so the dialog opens on that tag's soul (t/4200). */
  onOpenSoulDoc?: (nodeTags?: readonly string[]) => void;
  chipDepth?: number;
  conflict?: NodeConflict;
  resolveUrl?: string | null;
}

const ALL_CATEGORIES: Category[] = ['Desires', 'Beliefs', 'Intentions'];

/** BDI layer guidance for each category */
const BDI_GUIDANCE: Record<Category, string> = {
  'Beliefs': 'Beliefs — empirical claims that could be verified or falsified with evidence.',
  'Desires': 'Desires — normative commitments about what should happen or what matters.',
  'Intentions': 'Intentions — reasoning strategies and argumentative approaches for how to think about something.',
};

/** Singular form with article for genus-differentia descriptions */
type NodeDetailTabId = 'possiblyRelated' | 'steelman' | 'lineage' | 'related' | 'attributes' | 'conflicts' | 'phrases' | 'sources' | 'facts' | 'cruxes' | 'research' | 'history';

// t/4826 (Design spec §2): the What/Why/How filter.
// t/1197: one Sources tab, under Why (it was in Why and How, and the two counts could disagree).
const TAB_GROUPS: Record<NodeDetailTabGroup, NodeDetailTabId[]> = {
  what: ['steelman', 'possiblyRelated', 'related', 'attributes'], // t/2581 (PI): Strongest objection, then Possibly Aligned (the default only when the item has cross-camp rows, D-210 b), then Knowledge Graph
  why: ['lineage', 'sources', 'conflicts', 'cruxes'],
  how: ['facts', 'phrases', 'history', 'research'],
};

// t/1197 (usability proposal F1): the editor tabs show only in the Advanced view.
const ADVANCED_ONLY_TABS: readonly NodeDetailTabId[] = ['attributes', 'phrases', 'history', 'research'];

function visibleTabs(group: NodeDetailTabGroup, mode: 'simple' | 'advanced'): NodeDetailTabId[] {
  return TAB_GROUPS[group].filter(id => mode === 'advanced' || !ADVANCED_ONLY_TABS.includes(id));
}

interface NodeDetailAccentRowProps {
  nodeDetailMode: 'simple' | 'advanced';
  node: PovNode;
  pov: Pov;
  readOnly?: boolean;
  descMode: 'formal' | 'plain';
  setDescMode: (mode: 'formal' | 'plain') => void;
  isEditing: boolean;
  setIsEditing: (value: boolean | ((v: boolean) => boolean)) => void;
  updatePovNode: (pov: Pov, id: string, updates: Partial<PovNode>) => void;
}

function NodeDetailAccentRow({ nodeDetailMode, node, pov, readOnly, descMode, setDescMode, isEditing, setIsEditing, updatePovNode }: NodeDetailAccentRowProps) {
  return (
    <div className="nd-accent-description-row">
      <div className="nd-accent-rule" />
      {nodeDetailMode === 'advanced' && (
        <AdvancedDescriptionToolbar
          descMode={descMode}
          setDescMode={setDescMode}
          hasPlainDescription={!!node.plain_description}
          showEdit={!readOnly && (node.description ? true : false)}
          isEditing={isEditing}
          onToggleEdit={() => setIsEditing(v => !v)}
          showRegenerate={!readOnly}
          regenerateGenerating={isRegenerateDisabled(node.plain_description, node.plain_description_provenance)}
          regenerateLocked={isProtectedPlainDescription(node.plain_description_provenance)}
          onRegenerate={() => triggerPovNodeRegeneration(pov, node.id, node.description, updatePovNode, node.plain_description_provenance)}
        />
      )}
    </div>
  );
}

/** t/4826 (Design spec §2): when the tab group changes, keep the active tab if it's in the new
 *  group; otherwise open the new group's first tab. */
function useTabGroupSwitch(tabGroup: NodeDetailTabGroup, mode: 'simple' | 'advanced', activeTab: NodeDetailTabId, setActiveTab: (tab: NodeDetailTabId) => void, prefer: NodeDetailTabId | null) {
  useEffect(() => {
    const tabs = visibleTabs(tabGroup, mode);
    if (!tabs.includes(activeTab)) {
      setActiveTab(prefer && tabs.includes(prefer) ? prefer : tabs[0]); // `prefer`: the group's default: Possibly Aligned when the item has cross-camp rows (D-210 b), else the group's first tab
    }
  }, [tabGroup, mode, activeTab, setActiveTab, prefer]);
}

/** Edit-history entry count for the History tab badge (extracted so the optional-chain access doesn't add to NodeDetail's own complexity count). */
// t/4919 (should-fix, TL review on #4648, p/356#162): the lineage tab's default-expanded chip
// is the first entry in its own sort order — now actually shared via sortedLineageLabels
// (NodeDetailLineageTab.tsx), not a second inline copy that could drift from it.
function firstLineageLabel(node: PovNode): string | null {
  return sortedLineageLabels(node)[0] ?? null;
}

function getEditHistoryLength(node: PovNode): number | undefined {
  return node._edit_history?.length;
}

// ── Simple-view last-edited line (t/3022, TL Option-3 ruling) ─────────────────
// Surfaces the who/when accountability datum in Simple view, where the full
// History tab is Advanced-only (t/3021 locks that gating). Prefers the canonical
// _edit_meta last-edited fields, falling back to the most-recent _edit_history
// entry. Formatting mirrors NodeEditHistory but is kept local here to avoid a new
// cross-module export (trivial-change scope).
function NodeLastEditedLine({ node }: { node: PovNode }) {
  // t/4574 spec §2.6: shows in both Simple and Advanced now (History tab still has the full log).
  const latest = node._edit_history?.[node._edit_history.length - 1];
  // t/2454 (PI, Design t/2454#2): the footer is the DATE only, no 'by <name>' (the History tab rows keep the who). Shown whenever a date exists, even with no user; nothing without a date.
  const when = node._edit_meta?.last_edited_at ?? latest?.timestamp;
  if (!when) return null;
  const parsed = new Date(when);
  const date = Number.isNaN(parsed.getTime()) ? when : parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <div className="nd-last-edited">
      Last edited <time dateTime={when}>{date}</time>
    </div>
  );
}

export function NodeDetail({ pov, node, readOnly: readOnlyProp, onPin, onSimilarSearch, onRelated, onOpenSoulDoc, chipDepth = 0, conflict, resolveUrl }: NodeDetailProps) {
  const taxStore = useTaxonomyStore();
  const { updatePovNode, deletePovNode, movePovNodeCategory, movePovNode, validationErrors, getAllNodeIds, getAllConflictIds, runAttributeFilter, showAttributeInfo, navigateToLineage, setToolbarPanel, selectedEdge, relatedNodeId, loadEdges, edgesFile, setSelectedNodeId, getLabelForId, aggregatedCruxes, showCruxDetail, conflicts, situations } = taxStore;
  const authInfo = useAuthStatus();
  const isAdmin = useIsAdmin();
  // t/1172: a reader who cannot write (anonymous, or a read-only principal) gets the reading view, not Edit, Regenerate and Remove.
  const readOnly = useReadOnlyUnlessCanWrite(readOnlyProp);
  // t/4826: the per-node Simple/Advanced override is retired — tool-gating (header icons,
  // description toolbar, Pin) now reads the rail's global viewMode directly.
  const topic = useTopic();
  const nodeDetailMode = usePreferencesStore(state => state.viewMode);
  const nodeDetailTabGroup = usePreferencesStore(state => state.nodeDetailTabGroup);
  const setNodeDetailTabGroup = usePreferencesStore(state => state.setNodeDetailTabGroup);
  const [descMode, setDescMode] = useDescriptionMode('formal'); // t/4574 spec §2.4: Advanced defaults to Formal
  const [showDelete, setShowDelete] = useState(false);
  const [isEditing, setIsEditing] = useState(false); // t/4641: description edit state, lifted from DescriptionSection
  const [activeTab, setActiveTabRaw] = useState<NodeDetailTabId>('steelman'); // t/2513: the existing default; Possibly related takes over once its rows load, only if there are any
  const aligned = usePossiblyRelated(node.id); // t/2513: fetched when the item opens, so the tab label can carry the cross-camp count
  const openPossiblyRelated = useCallback(() => setActiveTabRaw('possiblyRelated'), []);
  const setActiveTab = useDefaultToPossiblyRelated<NodeDetailTabId>(node.id, aligned, openPossiblyRelated, setActiveTabRaw); // a reader's own choice always wins
  // t/4919: lazy-seed to the first lineage entry so mount doesn't flash collapsed; the reset
  // effect below (keyed on node.id) re-applies the default on node change without re-forcing
  // it after the user has collapsed/picked a different chip for the current node.
  const [expandedLineage, setExpandedLineage] = useState<string | null>(() => firstLineageLabel(node));

  useTabGroupSwitch(nodeDetailTabGroup, nodeDetailMode, activeTab, setActiveTabRaw, possiblyRelatedIsDefault(aligned) ? 'possiblyRelated' : null);
  const [showDtDrilldown, setShowDtDrilldown] = useState(false);
  const [relatedSplitPct, setRelatedSplitPct] = useState(40);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  // Stored entity-name mentions for this node's reading-flow text (t/1898 §4.2). Fetched
  // only in the read-only (reading) context — the editable editor uses inputs, not link
  // spans. `reconstructNodeContainer` rebuilds the FULL container so every field's offset
  // basis is correct. `label` + `plain_description` linkify via `renderMentionField`; the
  // `description` field (rendered through `HighlightedTextarea`) interleaves its mention
  // segments with search/bold ranges via `descriptionMention` (t/1908).
  const mentionContainer = useMemo(
    () => reconstructNodeContainer(node),
    [node.label, node.description, node.plain_description],
  );
  const mentionKit = useContainerMentionKit(readOnly ? `node:${node.id}` : null, mentionContainer);
  const renderMentionField = mentionKit.renderField;
  const labelContent: ReactNode = readOnly ? renderMentionField('label', node.label) : node.label;
  // Only engage the segment path when there is a real link to render, so the common
  // no-mention read-only description keeps its exact existing formatting.
  const descSegments = readOnly ? mentionKit.segmentsFor('description') : [];
  const descriptionMention: DescriptionMention | undefined = descSegments.some(s => s.ref)
    ? { segments: descSegments, onSelectRef: mentionKit.onSelectRef }
    : undefined;
  // t/2811: plain-description read-only view also needs search highlight; build its mention
  // segments so it can render through the same HighlightedTextarea readOnly path.
  const plainSegments = readOnly ? mentionKit.segmentsFor('plain_description') : [];
  const plainDescriptionMention: DescriptionMention | undefined = plainSegments.length > 0
    ? { segments: plainSegments, onSelectRef: mentionKit.onSelectRef }
    : undefined;

  // Eagerly load facts index so count badge is available
  const [factCount, setFactCount] = useState(() => getFactCount(node.id));
  useEffect(() => {
    preloadFactsIndex();
    const t = setTimeout(() => setFactCount(getFactCount(node.id)), 500);
    return () => clearTimeout(t);
  }, [node.id]);

  const cruxCount = useMemo(
    () => aggregatedCruxes?.filter(c => c.linked_node_ids.includes(node.id)).length ?? 0,
    [aggregatedCruxes, node.id],
  );

  const conflictCount = useMemo(
    () => conflictsForNode(conflicts, node.id).length,
    [conflicts, node.id],
  );

  // Source document viewer state (Facts tab)
  const [selectedFact, setSelectedFact] = useState<SourceFact | null>(null);
  const [sourceDoc, setSourceDoc] = useState<SourceDocumentResolution | null>(null);
  const [sourceDocLoading, setSourceDocLoading] = useState(false);
  const [factSplitPct, setFactSplitPct] = useState(40);
  const factSplitRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selectedFact) { setSourceDoc(null); return; }
    let cancelled = false;
    setSourceDocLoading(true);
    api.resolveSourceDocument(selectedFact.doc_id)
      .then(res => { if (!cancelled) setSourceDoc(res); })
      .catch(err => {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'node-detail', level: 'error',
          message: 'Failed to resolve source document',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        if (!cancelled) setSourceDoc({ available: false, type: null });
      })
      .finally(() => { if (!cancelled) setSourceDocLoading(false); });
    return () => { cancelled = true; };
  }, [selectedFact]);

  // Clear fact selection on node change
  useEffect(() => { setSelectedFact(null); }, [node.id]);
  useEffect(() => { setIsEditing(false); }, [node.id]); // t/4641
  // t/4919: default the lineage tab's first chip open on node change (see firstLineageLabel).
  useEffect(() => {
    setExpandedLineage(firstLineageLabel(node));
  }, [node.id]);

  const handleFactSplitMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = factSplitRef.current;
    if (!container) return;
    const startY = e.clientY;
    const startPct = factSplitPct;
    const containerHeight = container.offsetHeight;
    const onMouseMove = (ev: MouseEvent) => {
      const dy = ev.clientY - startY;
      setFactSplitPct(Math.min(70, Math.max(20, startPct + (dy / containerHeight) * 100)));
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [factSplitPct]);

  const handleSplitMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    const startX = e.clientX;
    const startPct = relatedSplitPct;
    const containerWidth = container.offsetWidth;

    const onMouseMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const newPct = Math.min(70, Math.max(20, startPct + (dx / containerWidth) * 100));
      setRelatedSplitPct(newPct);
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [relatedSplitPct]);

  // Research prompt state
  const [researchText, setResearchText] = useState('');
  const [researchCopied, setResearchCopied] = useState(false);
  const researchTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Aphorism editing state (manual authoring only; AI generation removed t/3004)
  const [aphorismEditing, setAphorismEditing] = useState(false);
  const [aphorismDraft, setAphorismDraft] = useState('');

  useEffect(() => {
    setAphorismEditing(false);
  }, [node.id]);

  // Generate research prompt when tab is selected or node changes
  useEffect(() => {
    if (activeTab === 'research') {
      setResearchText(researchPrompt(node.label, node.description));
      setResearchCopied(false);
    }
  }, [activeTab, node.id, node.label, node.description]);

  const handleResearchCopy = async () => {
    try {
      await api.clipboardWriteText(researchText);
      setResearchCopied(true);
      setTimeout(() => setResearchCopied(false), 2000);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'node-detail', level: 'warn', message: 'clipboard write failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    }
  };

  // When switching to Related tab, set relatedNodeId and load edges without switching toolbar
  useEffect(() => {
    if (activeTab === 'related') {
      if (relatedNodeId !== node.id) {
        useTaxonomyStore.setState({ relatedNodeId: node.id, selectedEdge: null });
      }
      if (!edgesFile) {
        void loadEdges();
      }
    }
  }, [activeTab, node.id, relatedNodeId, edgesFile, loadEdges]);

  // Same-POV category moves
  const categoryMoveTargets: MoveTarget[] = ALL_CATEGORIES
    .filter(c => c !== node.category)
    .map(c => ({ label: c, action: () => movePovNodeCategory(pov, node.id, c) }));

  // Cross-POV transfers (every other POV × every category)
  const transferTargets: MoveTarget[] = topic.camps
    .map(c => c.key as Pov)
    .filter(p => p !== pov)
    .flatMap(p => ALL_CATEGORIES.map(c => ({
      label: `${topic.campByKey(p)?.label ?? p} / ${c}`,
      action: () => movePovNode(pov, node.id, p, c),
      isTransfer: true,
    })));

  const moveTargets = [...categoryMoveTargets, ...transferTargets];

  const allCcIds = getAllNodeIds().filter(id => nodeTypeFromIdIn(topic, id) === 'situation');
  const allConflictIds = getAllConflictIds();

  const err = (field: string) => validationErrors[`nodes.${node.id}.${field}`];
  const hasErrors = Object.keys(validationErrors).some(k => k.startsWith(`nodes.${node.id}.`));

  useEffect(() => {
    if (hasErrors && formRef.current) {
      const firstError = formRef.current.querySelector('.has-error');
      if (firstError) {
        firstError.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const input = firstError.querySelector<HTMLElement>('input, textarea');
        input?.focus();
      }
    }
  }, [hasErrors]);

  const update = (updates: Partial<PovNode>) => {
    if (readOnly) return;
    updatePovNode(pov, node.id, updates);
  };

  const addRef = (id: string) => {
    if (id && !node.situation_refs.includes(id)) {
      update({ situation_refs: [...node.situation_refs, id] });
    }
  };

  const removeRef = (ref: string) => {
    update({ situation_refs: node.situation_refs.filter(r => r !== ref) });
  };

  const addConflict = (id: string) => {
    if (id && !(node.conflict_ids || []).includes(id)) {
      update({ conflict_ids: [...(node.conflict_ids || []), id] });
    }
  };

  const removeConflict = (id: string) => {
    update({ conflict_ids: (node.conflict_ids || []).filter(c => c !== id) });
  };

  return (
    <div ref={formRef} className="node-detail-tabbed">
      <PovMoveTagNotice nodeId={node.id} />
      <div className="nd-header">
        <NodeDetailHeaderTop
          node={node}
          readOnly={readOnly}
          err={err}
          update={update}
          labelContent={labelContent}
        />
        <SourceNotice nodeId={node.id} debates={node.debate_refs?.length} />
        <NodeDetailMetaLine
          pov={pov}
          node={node}
          readOnly={readOnly}
          isAdmin={isAdmin}
          nodeDetailMode={nodeDetailMode}
          tabGroup={nodeDetailTabGroup}
          setTabGroup={setNodeDetailTabGroup}
          onToggleDrilldown={() => setShowDtDrilldown(v => !v)}
          conflict={conflict}
          resolveUrl={resolveUrl}
          onOpenSoulDoc={onOpenSoulDoc}
          onSimilarSearch={onSimilarSearch}
          onPin={onPin}
          moveTargets={moveTargets}
          setShowDelete={setShowDelete}
        />
        <NodeDetailIssueTypeChips node={node} advanced={nodeDetailMode === 'advanced'} />

        <NodeDetailAphorismSection
          node={node}
          readOnly={readOnly}
          update={update}
          aphorismEditing={aphorismEditing}
          setAphorismEditing={setAphorismEditing}
          aphorismDraft={aphorismDraft}
          setAphorismDraft={setAphorismDraft}
          nodeDetailMode={nodeDetailMode}
        />
        {showDtDrilldown && node.graph_attributes?.debate_tested && (
          <DebateTestedDrilldown
            record={node.graph_attributes.debate_tested}
            description={node.description}
            onClose={() => setShowDtDrilldown(false)}
          />
        )}
      </div>

      {hasErrors && (
        <div className="validation-banner">
          <span className="validation-banner-icon">!</span>
          Please fix the highlighted fields before saving.
        </div>
      )}

      <NodeDetailAccentRow
        nodeDetailMode={nodeDetailMode}
        node={node}
        pov={pov}
        readOnly={readOnly}
        descMode={descMode}
        setDescMode={setDescMode}
        isEditing={isEditing}
        setIsEditing={setIsEditing}
        updatePovNode={updatePovNode}
      />

      {/* Description above tabs (t/4574) — shows in both Simple and Advanced views */}
      <DescriptionSection
        pov={pov}
        node={node}
        readOnly={readOnly}
        err={err}
        nodeDetailMode={nodeDetailMode}
        descMode={descMode}
        setDescMode={setDescMode}
        update={update}
        updatePovNode={updatePovNode}
        descriptionMention={descriptionMention}
        plainDescriptionMention={plainDescriptionMention}
        hideToolbar={nodeDetailMode === 'advanced'}
        isEditing={isEditing}
        setIsEditing={setIsEditing}
      />

      <NodeDetailTabBar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        conflictCount={conflictCount}
        cruxCount={cruxCount}
        factCount={factCount}
        editHistoryLength={getEditHistoryLength(node)}
        tabGroup={nodeDetailTabGroup}
        mode={nodeDetailMode}
        alignedCount={listedCount(aligned)}
      />

      {/* Tab content */}
      <NodeDetailTabContent
        aligned={aligned}
        openKnowledgeGraph={() => setActiveTab('related')}
        activeTab={activeTab}
        pov={pov}
        node={node}
        readOnly={readOnly}
        err={err}
        update={update}
        updatePovNode={updatePovNode}
        runAttributeFilter={runAttributeFilter}
        showAttributeInfo={showAttributeInfo}
        expandedLineage={expandedLineage}
        setExpandedLineage={setExpandedLineage}
        selectedEdge={selectedEdge}
        relatedSplitPct={relatedSplitPct}
        handleSplitMouseDown={handleSplitMouseDown}
        splitContainerRef={splitContainerRef}
        selectedFact={selectedFact}
        setSelectedFact={setSelectedFact}
        sourceDoc={sourceDoc}
        sourceDocLoading={sourceDocLoading}
        factSplitPct={factSplitPct}
        handleFactSplitMouseDown={handleFactSplitMouseDown}
        factSplitRef={factSplitRef}
        researchText={researchText}
        setResearchText={setResearchText}
        researchCopied={researchCopied}
        handleResearchCopy={handleResearchCopy}
        researchTextareaRef={researchTextareaRef}
      />

      {/* Footer (t/4574 spec §2.6) — both modes, after tab content. */}
      <NodeLastEditedLine node={node} />

      {showDelete && !readOnly && (
        <NodeDetailDeleteDialog
          node={node}
          pov={pov}
          authInfo={authInfo}
          campFilesList={campFiles(taxStore, topic).map(c => c.file)}
          situations={situations}
          edgesFile={edgesFile}
          deletePovNode={deletePovNode}
          onClose={() => setShowDelete(false)}
        />
      )}
    </div>
  );
}

// ── Tab content switch (extracted from NodeDetail for complexity) ──

interface NodeDetailTabContentProps {
  aligned: PossiblyRelated;
  openKnowledgeGraph: () => void;
  activeTab: NodeDetailTabId;
  pov: Pov;
  node: PovNode;
  readOnly?: boolean;
  err: (field: string) => string | undefined;
  update: (updates: Partial<PovNode>) => void;
  updatePovNode: (pov: Pov, id: string, updates: Partial<PovNode>) => void;
  runAttributeFilter: (field: string, value: string) => void;
  showAttributeInfo: (field: string, value: string) => void;
  expandedLineage: string | null;
  setExpandedLineage: (v: string | null) => void;
  selectedEdge: unknown;
  relatedSplitPct: number;
  handleSplitMouseDown: (e: React.MouseEvent) => void;
  splitContainerRef: React.RefObject<HTMLDivElement | null>;
  selectedFact: SourceFact | null;
  setSelectedFact: (f: SourceFact | null) => void;
  sourceDoc: SourceDocumentResolution | null;
  sourceDocLoading: boolean;
  factSplitPct: number;
  handleFactSplitMouseDown: (e: React.MouseEvent) => void;
  factSplitRef: React.RefObject<HTMLDivElement | null>;
  researchText: string;
  setResearchText: (v: string) => void;
  researchCopied: boolean;
  handleResearchCopy: () => void;
  researchTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
}

function NodeDetailTabContent(props: NodeDetailTabContentProps) {
  const { activeTab, pov, node, readOnly, err, update, updatePovNode, runAttributeFilter, showAttributeInfo, expandedLineage, setExpandedLineage, selectedEdge, relatedSplitPct, handleSplitMouseDown, splitContainerRef, selectedFact, setSelectedFact, sourceDoc, sourceDocLoading, factSplitPct, handleFactSplitMouseDown, factSplitRef, researchText, setResearchText, researchCopied, handleResearchCopy, researchTextareaRef } = props;
  const content: Record<NodeDetailTabId, () => ReactNode> = {
    possiblyRelated: () => <PossiblyRelatedTab key={node.id} nodeId={node.id} nodeLabel={node.label} pov={pov} aligned={props.aligned} onOpenKnowledgeGraph={props.openKnowledgeGraph} />,
    steelman: () => <NodeDetailSteelmanTab node={node} readOnly={readOnly} update={update} />,
    lineage: () => <NodeDetailLineageTab node={node} expandedLineage={expandedLineage} setExpandedLineage={setExpandedLineage} showAttributeInfo={showAttributeInfo} />,
    related: () => <NodeDetailRelatedTab selectedEdge={selectedEdge} relatedSplitPct={relatedSplitPct} handleSplitMouseDown={handleSplitMouseDown} splitContainerRef={splitContainerRef} />,
    conflicts: () => <ConflictsPanel nodeId={node.id} />,
    cruxes: () => <RelatedCruxes nodeId={node.id} mode="full" />,
    attributes: () => <NodeDetailAttributesTab node={node} readOnly={readOnly} pov={pov} err={err} updatePovNode={updatePovNode} update={update} runAttributeFilter={runAttributeFilter} showAttributeInfo={showAttributeInfo} />,
    phrases: () => <PhrasesPanel nodeId={node.id} />,
    sources: () => <SourcesPanel nodeId={node.id} />,
    facts: () => <NodeDetailFactsTab node={node} selectedFact={selectedFact} setSelectedFact={setSelectedFact} sourceDoc={sourceDoc} sourceDocLoading={sourceDocLoading} factSplitPct={factSplitPct} handleFactSplitMouseDown={handleFactSplitMouseDown} factSplitRef={factSplitRef} />,
    research: () => <NodeDetailResearchTab node={node} researchText={researchText} setResearchText={setResearchText} researchCopied={researchCopied} handleResearchCopy={handleResearchCopy} researchTextareaRef={researchTextareaRef} />,
    history: () => <NodeEditHistory editMeta={node._edit_meta} editHistory={node._edit_history} descriptionHistory={node.description_history} labelHistory={node.label_history} />,
  };
  return <div className="node-detail-tab-content">{content[activeTab]()}</div>;
}

// ── Delete confirmation dialog (extracted from NodeDetail for complexity) ──

interface NodeDetailDeleteDialogProps {
  node: PovNode;
  pov: Pov;
  authInfo: AuthInfo | null;
  /** Each camp's loaded file, in the topic's order. */
  campFilesList: (PovTaxonomyFile | null)[];
  situations: SituationsFile | null;
  edgesFile: EdgesFile | null;
  deletePovNode: (pov: Pov, nodeId: string) => void;
  onClose: () => void;
}

function NodeDetailDeleteDialog({ node, pov, authInfo, campFilesList, situations, edgesFile, deletePovNode, onClose }: NodeDetailDeleteDialogProps) {
  // t/3852: exhaustive, not sampled — computed fresh at dialog-open time so a stale closure
  // can't under-report after the user has been editing edges/situations.
  const danglingCounts = countDanglingReferences(node.id, campFilesList, situations, edgesFile);
  return (
    <DeleteConfirmDialog
      itemLabel={node.label}
      danglingWarning={formatDanglingWarning(danglingCounts)}
      onConfirm={() => {
        deletePovNode(pov, node.id);
        void api.logNodeDeletion({
          nodeId: node.id,
          pov,
          label: node.label,
          user: authInfo?.user || '_anonymous', // AuthInfo is web-only; Electron falls back to '_anonymous' here (t/3859's writer can supplement with the OS username)
          danglingEdges: danglingCounts.edges,
          danglingSituationRefs: danglingCounts.situationRefs,
          danglingChildren: danglingCounts.children,
        });
        onClose();
      }}
      onCancel={onClose}
    />
  );
}

// ── Node header: title + actions (extracted from NodeDetail for complexity) ──

interface NodeDetailHeaderTopProps {
  node: PovNode;
  readOnly?: boolean;
  err: (field: string) => string | undefined;
  update: (updates: Partial<PovNode>) => void;
  /** Read-only label content (may carry linkified entity mentions, t/1898); falls back to node.label. */
  labelContent?: ReactNode;
}

// t/4574: the admin "⋯" and the read-only Pin fallback moved to the single meta-line menu
// (spec §2.2 — "exactly one ⋯, at top right"). This header row is now just the title.
function NodeDetailHeaderTop({ node, readOnly, err, update, labelContent }: NodeDetailHeaderTopProps) {
  return (
    <div className="nd-header-top">
      <div className="nd-header-title">
        {readOnly ? (
          <span className="nd-header-label" title={node.label}>{labelContent ?? node.label}</span>
        ) : (
          <InlineEditTitle
            value={node.label}
            onChange={(v) => update({ label: v })}
            hasError={!!err('label')}
            placeholder="Label"
            ariaLabel="Label"
          />
        )}
      </div>
    </div>
  );
}

// ── Meta line: category/id/status + header icons + toggle + single "⋯" (t/4574 spec §2.1-2.2) ──
// Extracted from NodeDetail for complexity (ticket's own instruction: extract rather than raise
// the baseline).

interface NodeDetailTabGroupToggleProps {
  tabGroup: NodeDetailTabGroup;
  setTabGroup: (group: NodeDetailTabGroup) => Promise<void>;
}

const TAB_GROUP_ORDER: { id: NodeDetailTabGroup; label: string }[] = [
  { id: 'what', label: 'What' },
  { id: 'why', label: 'Why' },
  { id: 'how', label: 'How' },
];

// t/4826 (Design spec §1): replaces the per-node Simple/Advanced toggle with the panel-wide
// What/Why/How tab-group filter. Same radiogroup / roving-tabIndex pattern as the retired
// NodeDetailViewToggle.
function NodeDetailTabGroupToggle({ tabGroup, setTabGroup }: NodeDetailTabGroupToggleProps) {
  const moveFocus = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const nextIndex = e.key === 'ArrowRight'
      ? (index + 1) % TAB_GROUP_ORDER.length
      : (index - 1 + TAB_GROUP_ORDER.length) % TAB_GROUP_ORDER.length;
    void setTabGroup(TAB_GROUP_ORDER[nextIndex].id);
    const sibling = e.key === 'ArrowRight' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
    (sibling as HTMLButtonElement | null)?.focus();
  };
  return (
    <div className="nd-header-toggle" role="radiogroup" aria-label="Tab group">
      {TAB_GROUP_ORDER.map((group, index) => (
        <button
          key={group.id}
          className={`nd-toggle-btn ${tabGroup === group.id ? 'active' : ''}`}
          role="radio"
          aria-checked={tabGroup === group.id}
          tabIndex={tabGroup === group.id ? 0 : -1}
          onClick={() => void setTabGroup(group.id)}
          onKeyDown={(e) => moveFocus(e, index)}
        >
          {group.label}
        </button>
      ))}
    </div>
  );
}

interface NodeDetailMetaLineProps {
  pov: Pov;
  node: PovNode;
  readOnly?: boolean;
  isAdmin: boolean;
  nodeDetailMode: 'simple' | 'advanced';
  tabGroup: NodeDetailTabGroup;
  setTabGroup: (group: NodeDetailTabGroup) => Promise<void>;
  onToggleDrilldown: () => void;
  conflict?: NodeConflict;
  resolveUrl?: string | null;
  onOpenSoulDoc?: (nodeTags?: readonly string[]) => void;
  onSimilarSearch?: () => void;
  onPin?: () => void;
  moveTargets: MoveTarget[];
  setShowDelete: (v: boolean) => void;
}

function NodeDetailMetaLine({ pov, node, readOnly, isAdmin, nodeDetailMode, tabGroup, setTabGroup, onToggleDrilldown, conflict, resolveUrl, onOpenSoulDoc, onSimilarSearch, onPin, moveTargets, setShowDelete }: NodeDetailMetaLineProps) {
  const relocated: RelocatedMenuItems = {
    onSimilarSearch,
    onOpenSoulDoc: onOpenSoulDoc ? () => onOpenSoulDoc(node.pov_tags) : undefined,
    nodeId: node.id,
  };
  const pinnedWhenAdvanced = nodeDetailMode === 'advanced' ? onPin : undefined;
  return (
    <div className="nd-header-meta">
      <span className="nd-meta-left">
        <span className="nd-header-cat" data-cat={node.category}>
          <span className="nd-header-cat-dot" data-cat={node.category} />
          {node.category.toUpperCase()}
          <FieldHelp text={BDI_GUIDANCE[node.category]} />
        </span>
        <span className="nd-meta-sep">/</span>
        <span className="nd-header-id">{node.id}</span>
        <NodeStatusBadge node={node} onToggleDrilldown={onToggleDrilldown} />
        <EditConflictBadge conflict={conflict} resolveUrl={resolveUrl} />
      </span>

      {/* Simple/Advanced toggle + header icons + single overflow menu (t/4574) — top right */}
      <div className="nd-header-controls">
        {nodeDetailMode === 'advanced' && (
          <>
            <span className="nd-header-icons">
              <TheoryLink docPath="docs/taxonomy-ontology-guide.md" text="Taxonomy ontology guide" compact />
              <TheoryLink docPath="research/comp-linguist/docs/soul-documents-analysis.md" text="Soul documents analysis" compact />
              {onOpenSoulDoc && (
                <button className="nd-header-btn" onClick={() => onOpenSoulDoc(node.pov_tags)} title="Soul document" aria-label="Soul document">&#x1f4dc;</button>
              )}
            </span>
            <span className="nd-header-divider" />
          </>
        )}
        <NodeDetailTabGroupToggle tabGroup={tabGroup} setTabGroup={setTabGroup} />
        {/* Single admin-gated overflow menu (t/4574 spec §2.2) — absorbs Search taxonomy,
            BDI grounding, Copy link and Find similar ahead of the existing entries. */}
        {isAdmin && !readOnly && (
          <OverflowMenu entries={buildOverflowEntries(
            moveTargets,
            () => setShowDelete(true),
            () => void useTaxonomyStore.getState().runNodeCritique(pov, node),
            pinnedWhenAdvanced,
            relocated,
          )} />
        )}
        {isAdmin && readOnly && (
          <OverflowMenu entries={buildReadOnlyOverflowEntries(relocated, pinnedWhenAdvanced)} />
        )}
      </div>
    </div>
  );
}

// ── Issue-type chip row (t/4834; part of t/4828-G) ──
// Under the category/id line. Renders nothing when `issue_types` is absent — only a corpus
// write (t/4828-F) populates it, so most nodes have none yet. Primary-first order (the
// schema's array order is the authoritative one, per t/4832). Advanced mode adds confidence
// (from `issue_types_provenance.confidence`, keyed by issue type) and method per chip.

interface NodeDetailIssueTypeChipsProps {
  node: PovNode;
  advanced: boolean;
}

function NodeDetailIssueTypeChips({ node, advanced }: NodeDetailIssueTypeChipsProps) {
  const issueTypes = node.graph_attributes?.issue_types;
  const provenance = node.graph_attributes?.issue_types_provenance;
  if (!issueTypes) return null;
  if (issueTypes.length === 0) {
    // [] is a valid, distinct "classified as none" state (vs. absent = not yet classified) —
    // only worth surfacing to admins who'd otherwise wonder why no chips show.
    if (!advanced) return null;
    return <div className="nd-issue-type-chips nd-issue-type-chips-empty">No issue type</div>;
  }
  return (
    <div className="nd-issue-type-chips">
      {issueTypes.map((type) => (
        <span key={type} className="nd-issue-type-chip" title={getDefinitionForIssueType(type)}>
          {getLabelForIssueType(type)}
          {advanced && provenance && (
            <span className="nd-issue-type-chip-meta">
              {formatIssueTypeConfidence(provenance.confidence[type])} · {provenance.method}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

function formatIssueTypeConfidence(confidence: number | undefined): string {
  return confidence == null ? '?' : `${Math.round(confidence * 100)}%`;
}

// ── Aphorism display / editing / regeneration proposal (extracted from NodeDetail for complexity) ──

interface NodeDetailAphorismSectionProps {
  node: PovNode;
  readOnly?: boolean;
  update: (updates: Partial<PovNode>) => void;
  aphorismEditing: boolean;
  setAphorismEditing: (v: boolean) => void;
  aphorismDraft: string;
  setAphorismDraft: (v: string) => void;
  nodeDetailMode?: 'simple' | 'advanced';
}

function NodeDetailAphorismSection({ node, readOnly, update, aphorismEditing, setAphorismEditing, aphorismDraft, setAphorismDraft, nodeDetailMode }: NodeDetailAphorismSectionProps) {
  return (
    <>
      {/* Aphorism display */}
      {aphorismEditing && !readOnly ? (
        <>
          <input
            className="nd-aphorism-input"
            value={aphorismDraft}
            onChange={(e) => setAphorismDraft(e.target.value)}
            placeholder="Enter aphorism…"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                update({ graph_attributes: { ...node.graph_attributes!, aphorism: aphorismDraft || undefined } });
                setAphorismEditing(false);
              } else if (e.key === 'Escape') {
                setAphorismEditing(false);
              }
            }}
          />
          <div className="nd-aphorism-actions">
            <button onClick={() => {
              update({ graph_attributes: { ...node.graph_attributes!, aphorism: aphorismDraft || undefined } });
              setAphorismEditing(false);
            }}>Save</button>
            <button onClick={() => setAphorismEditing(false)}>Cancel</button>
          </div>
        </>
      ) : node.graph_attributes?.aphorism ? (
        <div className="nd-aphorism">
          <span className="nd-aphorism-text">&ldquo;{node.graph_attributes.aphorism}&rdquo;</span>
          {!readOnly && (
            <button
              className="nd-aphorism-edit-btn"
              onClick={() => { setAphorismDraft(node.graph_attributes?.aphorism ?? ''); setAphorismEditing(true); }}
              title="Edit aphorism"
            >&#9998;</button>
          )}
        </div>
      ) : null}
    </>
  );
}

// ── Tab bar (extracted from NodeDetail for complexity) ──

interface NodeDetailTabBarProps {
  activeTab: NodeDetailTabId;
  setActiveTab: (tab: NodeDetailTabId) => void;
  conflictCount: number;
  cruxCount: number;
  factCount: number;
  editHistoryLength: number | undefined;
  tabGroup: NodeDetailTabGroup;
  mode: 'simple' | 'advanced';
  /** t/2513: cross-camp rows once loaded; null until then (the label shows no count). */
  alignedCount: number | null;
}

/** Count pill (t/4574 spec §2.5) — neutral grey, except Conflicts above 0, which is red-tinted. */
function TabCountPill({ count, isConflicts }: { count: number; isConflicts?: boolean }) {
  if (count <= 0) return null;
  return <span className={`node-detail-tab-pill${isConflicts ? ' node-detail-tab-pill-danger' : ''}`}>{count}</span>;
}

// t/4826 (Design spec §2): tabs are filtered and ordered by the active tab group.
// t/1197: Attributes, Phrases, History and Research show only in the Advanced view.
function NodeDetailTabBar({ activeTab, setActiveTab, conflictCount, cruxCount, factCount, editHistoryLength, tabGroup, mode, alignedCount }: NodeDetailTabBarProps) {
  const rowRef = useActiveTabInView<HTMLDivElement>(activeTab); // t/2506
  const tabMeta: Record<NodeDetailTabId, { label: string; count?: number; danger?: boolean }> = {
    possiblyRelated: { label: 'Possibly Aligned', count: alignedCount ?? undefined },
    steelman: { label: 'Strongest objection' },
    lineage: { label: 'Intellectual Lineage' },
    related: { label: 'Knowledge Graph' },
    attributes: { label: 'Attributes' },
    conflicts: { label: 'Conflicts', count: conflictCount, danger: true },
    cruxes: { label: 'Cruxes', count: cruxCount },
    phrases: { label: 'Phrases' },
    sources: { label: 'Sources' },
    facts: { label: 'Facts', count: factCount },
    research: { label: 'Research' },
    history: { label: 'History', count: editHistoryLength },
  };
  return (
    <div ref={rowRef} className="node-detail-tabs" role="tablist">
      {visibleTabs(tabGroup, mode).map(id => {
        const meta = tabMeta[id];
        return (
          <button
            key={id}
            role="tab"
            aria-selected={activeTab === id}
            className={`node-detail-tab ${activeTab === id ? 'node-detail-tab-active' : ''}`}
            onClick={() => setActiveTab(id)}
          >
            {meta.label}
            {meta.count !== undefined && <TabCountPill count={meta.count} isConflicts={meta.danger} />}
          </button>
        );
      })}
    </div>
  );
}

// ── Content tab: node metrics row (extracted from NodeDetail for complexity) ──
// t/3393: Debate Tested must show on every BDI category, not only Beliefs — the underlying
// debate_tested record is populated on Desires/Intentions nodes too (confirmed against live
// data), so this row itself is no longer Beliefs-exclusive. Confidence stays Beliefs-gated: it's
// a genuinely Beliefs-specific metric (empirical-claim confidence) that's only sparsely populated
// elsewhere (legacy/cross-cutting data), and the ticket didn't ask to change its visibility.

interface NodeMetricsRowProps {
  node: PovNode;
}

// t/4574 spec §2.1/§2.5: the Debate-Tested status moved to the meta line (NodeStatusBadge) —
// it no longer shows here too (TL review, t/4574#8 point 7: "don't show it twice").
function NodeMetricsRow({ node }: NodeMetricsRowProps) {
  if (node.category !== 'Beliefs' || node.confidence == null) return null;
  return (
    <div className="nd-metrics-row">
      <span className="nd-metric" title="Confidence score">
        Confidence: <strong>{node.confidence.toFixed(2)}</strong>
      </span>
    </div>
  );
}

// DescriptionSection extracted to ./NodeDescriptionSection (ADR-007 file-size ceiling; t/2811/t/2812).

// t/4826: Steelman Vulnerability and Intellectual Lineage promoted from collapsible sub-sections
// of the retired Analysis tab to standalone always-expanded tabs — extracted to
// NodeDetailSteelmanTab.tsx and NodeDetailLineageTab.tsx (see those files for the former
// SteelmanVulnerabilitySection / IntellectualLineageSection / LineageChip implementations).

// ── Attributes tab (extracted from NodeDetail for complexity) ──

interface NodeDetailAttributesTabProps {
  node: PovNode;
  readOnly?: boolean;
  pov: Pov;
  err: (field: string) => string | undefined;
  updatePovNode: (pov: Pov, id: string, updates: Partial<PovNode>) => void;
  update: (updates: Partial<PovNode>) => void;
  runAttributeFilter: (field: string, value: string) => void;
  showAttributeInfo: (field: string, value: string) => void;
}

// t/4826 (Design spec §3): the metrics row and POV tags move here, to the top of Attributes,
// from the retired Analysis tab. Both are node-level fields independent of graph_attributes, so
// they render even when the node has none — only GraphAttributesPanel itself stays gated on it.
function NodeDetailAttributesTab({ node, readOnly, pov, err, updatePovNode, update, runAttributeFilter, showAttributeInfo }: NodeDetailAttributesTabProps) {
  const canEditPovTags = useCanEditPovTags();
  return (
    <>
      {/* t/3393: Debate Tested must show on every BDI category, not only Beliefs. */}
      <NodeMetricsRow node={node} />

      {!readOnly && err('label') && (
        <div className="error-text">{err('label')}</div>
      )}

      {/* t/3961: POV tags (registry tags only; hidden when the POV has none and the node carries none). */}
      {/* t/4167: tags are admin-only; the rest of the node stays editable. */}
      <PovTagEditor pov={pov} tags={node.pov_tags} readOnly={!!readOnly || !canEditPovTags} error={err('pov_tags')} onChange={(next) => update({ pov_tags: next })} />

      {node.graph_attributes && (
        <GraphAttributesPanel
          attrs={node.graph_attributes}
          nodeId={node.id}
          onBadgeClick={runAttributeFilter}
          onShowAttributeInfo={showAttributeInfo}
          onUpdatePolicyActions={readOnly ? undefined : (actions) => updatePovNode(pov, node.id, { graph_attributes: { ...node.graph_attributes!, policy_actions: actions } })}
          onUpdateAssumptions={readOnly ? undefined : (assumes) => updatePovNode(pov, node.id, { graph_attributes: { ...node.graph_attributes!, assumes } })}
          readOnly={readOnly}
          defaultOpen
          nodeCategory={node.category}
          confidence={node.confidence}
          priority={node.priority}
          operationality={node.operationality}
          doctrinallyAnchored={node.doctrinally_anchored}
          evidentialConfidence={node.evidential_confidence}
          confidenceHistory={node.confidence_history}
          priorityHistory={node.priority_history}
          operationalityHistory={node.operationality_history}
          onUpdateWeightedBdi={readOnly ? undefined : (updates) => update(updates)}
        />
      )}
    </>
  );
}

// ── Facts tab (extracted from NodeDetail for complexity) ──

interface NodeDetailFactsTabProps {
  node: PovNode;
  selectedFact: SourceFact | null;
  setSelectedFact: (f: SourceFact | null) => void;
  sourceDoc: SourceDocumentResolution | null;
  sourceDocLoading: boolean;
  factSplitPct: number;
  handleFactSplitMouseDown: (e: React.MouseEvent) => void;
  factSplitRef: React.RefObject<HTMLDivElement | null>;
}

function NodeDetailFactsTab({ node, selectedFact, setSelectedFact, sourceDoc, sourceDocLoading, factSplitPct, handleFactSplitMouseDown, factSplitRef }: NodeDetailFactsTabProps) {
  // Co-mount WRITE side (t/1987 AC#2): supply the global ref setter so FactsPanel's
  // stored-mention ref-links linkify and open the app-level DetailPane host. Without
  // it FactsPanel gates to plain text per the t/1977 co-mount rule. The store setter
  // is global, so this reads it directly rather than threading a prop from the parent.
  const setSelectedRef = useDebateStore((s) => s.setSelectedRef);
  // t/678: an anonymous caller gets { available: false, signInRequired: true }; show the viewer (which renders the sign-in prompt) for it too.
  const showDocViewer = !!sourceDoc && (sourceDoc.available || sourceDoc.signInRequired === true);
  return (
    <div className="facts-split-container" ref={factSplitRef}>
      <div
        className="facts-split-list nd-split-height"
        /* eslint-disable-next-line local/no-inline-style -- height is a user-dragged split percentage, passed as a CSS custom property */
        style={showDocViewer ? { '--nd-split-height': `${factSplitPct}%` } as React.CSSProperties : undefined}
      >
        <FactsPanel nodeId={node.id} onSelectFact={setSelectedFact} onSelectRef={setSelectedRef} />
      </div>
      {sourceDocLoading && (
        <div className="facts-doc-loading">
          <span className="facts-doc-spinner" />
          Resolving source document...
        </div>
      )}
      {showDocViewer && (
        <>
          <div className="resize-handle resize-handle-horizontal" onMouseDown={handleFactSplitMouseDown} />
          <div
            className="facts-doc-pane nd-split-height"
            /* eslint-disable-next-line local/no-inline-style -- height is a user-dragged split percentage, passed as a CSS custom property */
            style={{ '--nd-split-height': `${100 - factSplitPct}%` } as React.CSSProperties}
          >
            <div className="facts-doc-header">
              <span className="facts-doc-title">{selectedFact?.doc_id}</span>
              <span className="facts-doc-type">{sourceDoc.type?.toUpperCase()}</span>
              <button className="facts-doc-close" onClick={() => setSelectedFact(null)} title="Close document viewer">&times;</button>
            </div>
            <SourceDocumentViewer doc={sourceDoc} claimText={selectedFact?.claim} />
          </div>
        </>
      )}
    </div>
  );
}

// ── Research tab (extracted from NodeDetail for complexity) ──

interface NodeDetailResearchTabProps {
  node: PovNode;
  researchText: string;
  setResearchText: (v: string) => void;
  researchCopied: boolean;
  handleResearchCopy: () => void;
  researchTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
}

function NodeDetailResearchTab({ node, researchText, setResearchText, researchCopied, handleResearchCopy, researchTextareaRef }: NodeDetailResearchTabProps) {
  return (
    <div className="node-detail-research">
      <EvidenceGraphSection nodeId={node.id} />
      <RelatedCruxes nodeId={node.id} mode="compact" />
      <div className="node-detail-research-header">
        <span className="node-detail-research-desc">Research prompt for this position. Edit as needed, then copy to clipboard.</span>
        <button
          className={`btn btn-sm${researchCopied ? '' : ' btn-ghost'}`}
          onClick={() => void handleResearchCopy()}
        >
          {researchCopied ? '✓ Copied' : 'Copy'}
        </button>
      </div>
      <textarea
        ref={researchTextareaRef}
        className="node-detail-research-textarea"
        value={researchText}
        onChange={(e) => setResearchText(e.target.value)}
        spellCheck={false}
      />
    </div>
  );
}

// ── Related Cruxes (shown in Research tab) ──

const CRUX_TYPE_COLORS: Record<string, string> = {
  empirical: 'var(--color-acc, #3b82f6)',
  values: 'var(--color-saf, #ef4444)',
  definitional: 'var(--color-skp, #f59e0b)',
};

function RelatedCruxes({ nodeId, mode = 'compact' }: { nodeId: string; mode?: 'compact' | 'full' }) {
  const { aggregatedCruxes, showCruxDetail, activeTab } = useTaxonomyStore();
  const topic = useTopic();
  const related = useMemo(() => {
    const filtered = aggregatedCruxes?.filter(c => c.linked_node_ids.includes(nodeId)) ?? [];
    return mode === 'full' ? [...filtered].sort((a, b) => b.frequency - a.frequency) : filtered;
  }, [aggregatedCruxes, nodeId, mode]);
  const [expanded, setExpanded] = useState(mode === 'full' || related.length <= 5);

  if (mode === 'compact' && (!aggregatedCruxes || related.length === 0)) return null;

  const handleCruxClick = (cruxId: string) => {
    const isPovTab = topic.campKeys.includes(activeTab);
    if (isPovTab) {
      showCruxDetail(cruxId);
    } else {
      const pov = nodePovFromIdIn(topic, nodeId);
      if (pov && topic.campKeys.includes(pov)) {
        const store = useTaxonomyStore.getState();
        store.navigateToNode(pov as TabId, nodeId);
        useTaxonomyStore.setState({ toolbarPanel: null });
        setTimeout(() => useTaxonomyStore.getState().showCruxDetail(cruxId), 0);
      } else {
        showCruxDetail(cruxId);
      }
    }
  };

  if (mode === 'full') {
    if (related.length === 0) {
      return <div className="related-cruxes-empty">No cruxes pivot on this item yet.</div>;
    }
    return (
      <div className="related-cruxes related-cruxes-full">
        {related.map(crux => (
          <CruxChip key={crux.id} crux={crux} onClick={() => handleCruxClick(crux.id)} showDetail />
        ))}
      </div>
    );
  }

  return (
    <div className="related-cruxes">
      <div
        className="related-cruxes-header"
        onClick={() => setExpanded(!expanded)}
        title={expanded ? 'Collapse' : 'Expand'}
      >
        <span className="related-cruxes-chevron">{expanded ? '▾' : '▸'}</span>
        Related Cruxes ({related.length})
      </div>
      {expanded && (
        <div className="related-cruxes-list">
          {related.map(crux => (
            <CruxChip key={crux.id} crux={crux} onClick={() => handleCruxClick(crux.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

function CruxChip({ crux, onClick, showDetail }: { crux: AggregatedCrux; onClick: () => void; showDetail?: boolean }) {
  const rs = crux.resolution_summary;
  const dominant = rs.resolved > 0 && rs.active === 0 ? 'resolved' : rs.irreducible > 0 && rs.active === 0 ? 'irreducible' : 'active';

  return (
    <button
      className={`btn btn-sm btn-ghost crux-chip${showDetail ? ' crux-chip-detail' : ''}`}
      onClick={onClick}
      title={`${crux.statement}\n\nType: ${crux.type} | Status: ${dominant}`}
    >
      <span
        className="crux-chip-dot"
        /* eslint-disable-next-line local/no-inline-style -- dot color is per crux-type, computed from CRUX_TYPE_COLORS */
        style={{ backgroundColor: CRUX_TYPE_COLORS[crux.type] ?? 'var(--text-muted)' }}
      />
      <span className="crux-chip-label">
        {showDetail ? (crux.question_form ?? crux.statement) : crux.statement}
      </span>
      <span className={`crux-chip-status crux-chip-status-${dominant}`}>
        {dominant}
      </span>
      {showDetail && (
        <span className="crux-chip-meta">
          {crux.type} · {crux.frequency}×
        </span>
      )}
    </button>
  );
}

// ── Source Document Viewer (shown in Facts tab bottom pane) ──

function highlightClaim(markdown: string, claim: string | undefined): string {
  if (!claim || !claim.trim()) return markdown;
  const escaped = claim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return markdown.replace(new RegExp(`(${escaped})`, 'gi'), '**==$1==**');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'source-doc-viewer', level: 'warn',
      message: 'Claim highlight regex failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
    return markdown;
  }
}

export function SourceDocumentViewer({ doc, claimText }: { doc: SourceDocumentResolution; claimText?: string }) {
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (contentRef.current) {
      const mark = contentRef.current.querySelector('.claim-highlight');
      mark?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [doc, claimText]);

  if (doc.signInRequired) return <SourceSignInPrompt />; // t/678: full text is sign-in only

  if (doc.type === 'pdf' && doc.path) {
    return (
      <iframe
        className="facts-doc-iframe"
        src={doc.path}
        title="Source document (PDF)"
        onError={() => {
          getGlobalRecorder()?.record({
            type: 'embed.load-failure',
            component: 'source-doc-viewer',
            level: 'warn',
            message: 'PDF iframe failed to load',
            data: { src: doc.path },
          });
        }}
      />
    );
  }

  if (doc.type === 'markdown' && doc.content) {
    const highlighted = highlightClaim(doc.content, claimText);
    const parts = highlighted.split(/\*\*==(.*?)==\*\*/g);
    return (
      <div className="facts-doc-markdown" ref={contentRef}>
        {parts.map((part, i) =>
          i % 2 === 1
            ? <mark key={i} className="claim-highlight">{part}</mark>
            : <span key={i}>{part}</span>
        )}
      </div>
    );
  }

  return <div className="facts-doc-empty">Unable to render this document type.</div>;
}

// EvidenceGraphSection extracted to ./EvidenceGraphSection.tsx (t/4574 line-count baseline).








