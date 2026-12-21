// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useEffect, useRef, useMemo, useCallback, type RefObject, type ReactNode } from 'react';
import { POV_META } from '@lib/electron-shared/povMeta';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { SituationNode } from '../../types/taxonomy';
import { interpretationText } from '../../types/taxonomy';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import type { SituationNodeUpdate } from '../../hooks/useTaxonomyStore/slices/taxonomyDataSlice';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { useReadOnlyUnlessCanWrite } from '../../hooks/useCanWrite';
import { countDanglingReferences, formatDanglingWarning } from '../../utils/danglingReferences';
import { useLongPressContextMenu } from '../../hooks/useLongPressContextMenu';
import { usePreferencesStore } from '../../store/preferencesStore';
import { DeleteConfirmDialog } from '../shared/DeleteConfirmDialog';
import { HighlightedTextarea } from '../shared/HighlightedField';
import { TypeaheadSelect } from '../shared/TypeaheadSelect';
import { EmptyState } from '../shared/EmptyState';
import { FieldHelp } from '../shared/FieldHelp';
import { LinkedChip } from '../shared/LinkedChip';
import { InlineEditTitle } from '../shared/InlineEditTitle';
import { useMentionRenderer } from '../shared/MentionField';
import { reconstructNodeContainer } from '../shared/mentionText';
import { GraphAttributesPanel } from '../taxonomy/GraphAttributesPanel';
import { getLineageInfo } from '../../data/lineageLookup';
import { researchPrompt } from '../../prompts/research';
import { SourcesPanel } from '../policy/SourcesPanel';
import { wordingSimilarity, WORDING_TITLE } from '../shared/wordingSimilarity';
import { SituationDebatePanel } from './SituationDebatePanel';
import { nodeTypeFromId } from '@lib/debate/nodeIdUtils';
import { api } from '@bridge';
import { triggerSituationNodeRegeneration, isRegenerateDisabled, isProtectedPlainDescription } from '../../utils/regeneratePlainDescription';
import { RegenerateButton } from '../shared/RegenerateButton';
import { useDescriptionMode, DescriptionToggle, type DescriptionMode } from '../shared/DescriptionToggle';
import { StakeholderSection } from '../organizations/StakeholderSection';
import { bandColor, DIVERGENCE_BANDS } from '../../lib/bandColor';
import { Term } from '../shared/Term';
import { AiGeneratedNote } from '../shared/AiGeneratedNote';
import './SituationDetail.css';
import { campFiles } from '../../hooks/useTaxonomyStore/campFiles'; // t/2674 PR1
import { useTopic } from '../../topic/TopicProvider';

interface SituationDetailProps {
  node: SituationNode;
  readOnly?: boolean;
  onPin?: () => void;
  onRelated?: () => void;
  onDebate?: () => void;
  chipDepth?: number;
}

type SitTab = 'overview' | 'attributes' | 'accelerationist' | 'safetyist' | 'skeptic' | 'debate' | 'sources' | 'research';
type SitPov = 'accelerationist' | 'safetyist' | 'skeptic';

function isPovTab(tab: SitTab): tab is SitPov {
  return tab === 'accelerationist' || tab === 'safetyist' || tab === 'skeptic';
}

type ErrFn = (field: string) => string | undefined;
// t/3888: the store's strict write-API type — interpretations can only be written as BDI objects.
type UpdateFn = (updates: SituationNodeUpdate) => void;
type UpdateSituationNodeFn = (id: string, updates: SituationNodeUpdate) => void;

const SIT_TABS: { id: SitTab; label: string; color: string }[] = [
  { id: 'overview', label: 'Overview', color: 'var(--text-primary)' },
  { id: 'attributes', label: 'Attributes', color: 'var(--text-primary)' },
  { id: 'accelerationist', label: POV_META.accelerationist.label, color: `var(${POV_META.accelerationist.cssVar})` },
  { id: 'safetyist', label: POV_META.safetyist.label, color: `var(${POV_META.safetyist.cssVar})` },
  { id: 'skeptic', label: POV_META.skeptic.label, color: `var(${POV_META.skeptic.cssVar})` },
  { id: 'debate', label: 'Debate', color: `var(${POV_META.situations.cssVar})` },
  { id: 'sources', label: 'Sources', color: 'var(--text-primary)' },
  { id: 'research', label: 'Research', color: 'var(--text-primary)' },
];

const POV_TITLES: Record<string, string> = {
  accelerationist: 'Accelerationist View: The Path to Progress',
  safetyist: 'Safetyist View: The Case for Caution',
  skeptic: 'Skeptic View: Questioning the Narrative',
};

// --- Presentational sub-components (props in → JSX out, no hooks) ---

/** Expanded detail panel for a selected intellectual-lineage chip. */
function LineageInlineDetail({ name, onClose }: { name: string; onClose: () => void }) {
  const info = getLineageInfo(name);
  if (!info) return (
    <div className="lineage-inline-detail">
      <div className="lineage-inline-header">
        <span className="lineage-inline-label">{name}</span>
        <button className="lineage-inline-close" onClick={onClose} title="Close">×</button>
      </div>
      <div className="lineage-inline-empty">No detailed information available for this lineage.</div>
    </div>
  );
  return (
    <div className="lineage-inline-detail">
      <div className="lineage-inline-header">
        <span className="lineage-inline-label">{info.label}</span>
        <button className="lineage-inline-close" onClick={onClose} title="Close">×</button>
      </div>
      <div className="lineage-inline-summary">{info.summary}</div>
      {info.example && (
        <div className="lineage-inline-example">
          <span className="lineage-inline-example-label">Example:</span> {info.example}
        </div>
      )}
      {info.links && info.links.length > 0 && (
        <div className="lineage-inline-links">
          {info.links.map((link, li) => (
            <a
              key={li}
              className="lineage-inline-link"
              href="#"
              onClick={(e) => { e.preventDefault(); void api.openExternal(link.url); }}
              title={link.url}
            >
              {link.label}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

interface SitHeaderProps {
  node: SituationNode;
  readOnly?: boolean;
  onDebate?: () => void;
  onPin?: () => void;
  err: ErrFn;
  hasErrors: boolean;
  update: UpdateFn;
  /** Read-only label content with stored entity-name mentions linkified (t/1905). */
  labelContent?: ReactNode;
}

/** Header (editable label + category badge + icon actions), validation banner, disagreement badge. */
function SitHeader({ node, readOnly, onDebate, onPin, err, hasErrors, update, labelContent }: SitHeaderProps) {
  return (
    <>
      {/* Header — matches POV detail layout (editable label + category badge + icon actions) */}
      <div className="nd-header">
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
          <span className="nd-header-id">{node.id}</span>
          <span className="nd-header-cat" data-cat="SITUATIONS">SITUATIONS</span>
        </div>
        <div className="nd-header-actions">
          {onDebate && (
            <button className="nd-header-btn" onClick={onDebate} title="Start a structured debate">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            </button>
          )}
          {onPin && (
            <button className="nd-header-btn" onClick={onPin} title="Pin for comparison">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>
            </button>
          )}
        </div>
      </div>

      {hasErrors && (
        <div className="validation-banner">
          <span className="validation-banner-icon">!</span>
          Please fix the highlighted fields before saving.
        </div>
      )}

      {!readOnly && err('label') && (
        <div className="error-text situation-detail-label-error-text">{err('label')}</div>
      )}

      {node.disagreement_type && (
        <div className="sit-detail-disagreement-type situation-detail-disagreement-mt">
          <span
            className="ga-badge"
            // eslint-disable-next-line local/no-inline-style -- dynamic: backgroundColor derived from node.disagreement_type
            style={{
              backgroundColor: {
                definitional: '#0891b2',
                interpretive: '#7c3aed',
                structural: '#d97706',
              }[node.disagreement_type] || '#64748b',
              color: '#fff',
              padding: '2px 8px',
              borderRadius: '4px',
              fontSize: '0.75rem',
              fontWeight: 600,
            }}
          >
            {node.disagreement_type.replace(/_/g, ' ')}
          </span>
        </div>
      )}
    </>
  );
}

interface SitDescriptionFieldProps {
  node: SituationNode;
  readOnly?: boolean;
  descMode: DescriptionMode;
  setDescMode: (mode: DescriptionMode) => void;
  err: ErrFn;
  update: UpdateFn;
  updateSituationNode: UpdateSituationNodeFn;
  /** Linkifies stored entity-name mentions in the plain-text reading box (t/1905). */
  renderMentionField?: (fieldName: string, fallback: string) => ReactNode;
}

/** Description form group with formal/plain toggle and regenerate. */
function SitDescriptionField({ node, readOnly, descMode, setDescMode, err, update, updateSituationNode, renderMentionField }: SitDescriptionFieldProps) {
  return (
    <div className={`form-group ${err('description') ? 'has-error' : ''}`}>
      <div className="description-header">
        <label>
          Description
          <FieldHelp text={'Genus-differentia format:\n"A situation that [differentia].\nEncompasses: ...\nExcludes: ..."\nEncompasses and Excludes must each start on a new line.'} />
        </label>
        <DescriptionToggle mode={descMode} onToggle={setDescMode} hasPlainDescription={!!node.plain_description} />
      </div>
      {descMode === 'formal' ? (
        <>
          <HighlightedTextarea
            value={node.description}
            onChange={(v) => update({ description: v })}
            rows={4}
            readOnly={readOnly}
          />
          {err('description') && <div className="error-text">{err('description')}</div>}
        </>
      ) : (
        <>
          {node.plain_description === null ? (
            <div className="plain-description-box plain-description-generating">Regenerating…</div>
          ) : (
            <div className="plain-description-box">
              {readOnly && renderMentionField
                ? renderMentionField(node.plain_description ? 'plain_description' : 'description', node.plain_description ?? node.description)
                : (node.plain_description ?? node.description)}
            </div>
          )}
          {!readOnly && (
            <RegenerateButton
              className="plain-description-regen"
              generating={isRegenerateDisabled(node.plain_description, node.plain_description_provenance)}
              locked={isProtectedPlainDescription(node.plain_description_provenance)}
              onRegenerate={() => triggerSituationNodeRegeneration(node.id, node.description, updateSituationNode, node.plain_description_provenance)}
            />
          )}
        </>
      )}
    </div>
  );
}

// t/3382/t/3384: touch devices never fire `contextmenu` on a long-press — extracted so
// useLongPressContextMenu can be called once per chip instance (can't call a hook inside .map()).
function LineageChip({ label, selected, onSelect, onShowInfo }: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  onShowInfo: () => void;
}) {
  const longPress = useLongPressContextMenu(useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    onShowInfo();
  }, [onShowInfo]));
  return (
    <span
      className={`ga-promoted-chip ga-promoted-chip-interactive${selected ? ' ga-promoted-chip-selected' : ''}`}
      onClick={(e) => { e.stopPropagation(); onSelect(); }}
      onContextMenu={longPress.onContextMenu}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
      onTouchCancel={longPress.onTouchCancel}
      title={`Click to view lineage info: "${label}"`}
    >
      {label}
    </span>
  );
}

interface SitOverviewTabProps {
  node: SituationNode;
  readOnly?: boolean;
  descMode: DescriptionMode;
  setDescMode: (mode: DescriptionMode) => void;
  err: ErrFn;
  update: UpdateFn;
  updateSituationNode: UpdateSituationNodeFn;
  expandedLineage: string | null;
  setExpandedLineage: (v: string | null) => void;
  showAttributeInfo: (attr: string, value: string) => void;
  allPovIds: string[];
  addLinked: (id: string) => void;
  removeLinked: (id: string) => void;
  chipDepth: number;
  renderMentionField?: (fieldName: string, fallback: string) => ReactNode;
}

/** Overview tab: description, divergence, steelman, intellectual lineage, linked nodes, stakeholders. */
function SitOverviewTab({
  node, readOnly, descMode, setDescMode, err, update, updateSituationNode,
  expandedLineage, setExpandedLineage, showAttributeInfo, allPovIds, addLinked, removeLinked, chipDepth,
  renderMentionField,
}: SitOverviewTabProps) {
  const isAdvanced = usePreferencesStore(st => st.viewMode) === 'advanced';
  return (
    <div className="sit-overview">
      <SitDescriptionField
        node={node}
        readOnly={readOnly}
        descMode={descMode}
        setDescMode={setDescMode}
        err={err}
        update={update}
        updateSituationNode={updateSituationNode}
        renderMentionField={renderMentionField}
      />

      {node.interpretation_divergence != null && (() => {
        const div = node.interpretation_divergence;
        const color = bandColor(div, DIVERGENCE_BANDS);
        const { label, note, technical } = wordingSimilarity(div);
        return (
          <div className="form-group">
            <label>{WORDING_TITLE}</label>
            <div className="situation-detail-divergence-row">
              {isAdvanced && (
                /* eslint-disable-next-line local/no-inline-style -- dynamic: divergence threshold color */
                <span style={{ fontWeight: 600, fontSize: '1.05rem', fontFamily: 'monospace', color }}>{div.toFixed(2)}</span>
              )}
              <div className="situation-detail-divergence-bar">
                {/* eslint-disable-next-line local/no-inline-style -- dynamic: computed width and threshold color */}
                <div style={{ width: `${Math.round(div * 100)}%`, height: '100%', background: color, borderRadius: 4 }} />
              </div>
              {/* eslint-disable-next-line local/no-inline-style -- dynamic: divergence threshold color */}
              <span style={{ fontSize: '0.72rem', fontWeight: 600, color, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</span>
            </div>
            <div className="situation-detail-divergence-desc">
              {note}
              {isAdvanced && ` ${technical}`}
            </div>
          </div>
        );
      })()}

      {node.graph_attributes?.steelman_vulnerability && (
        <div className="form-group">
          <label><Term term="Strongest objection" /></label>
          <AiGeneratedNote />
          {typeof node.graph_attributes.steelman_vulnerability === 'string' ? (
            <div className="ga-promoted-text">{node.graph_attributes.steelman_vulnerability}</div>
          ) : (
            <div className="ga-promoted-text">
              {node.graph_attributes.steelman_vulnerability.from_accelerationist && (
                <div><strong className="situation-detail-steelman-acc">Accelerationist:</strong> {node.graph_attributes.steelman_vulnerability.from_accelerationist}</div>
              )}
              {node.graph_attributes.steelman_vulnerability.from_safetyist && (
                <div><strong className="situation-detail-steelman-saf">Safetyist:</strong> {node.graph_attributes.steelman_vulnerability.from_safetyist}</div>
              )}
              {node.graph_attributes.steelman_vulnerability.from_skeptic && (
                <div><strong className="situation-detail-steelman-skp">Skeptic:</strong> {node.graph_attributes.steelman_vulnerability.from_skeptic}</div>
              )}
            </div>
          )}
        </div>
      )}

      {node.graph_attributes?.intellectual_lineage && node.graph_attributes.intellectual_lineage.length > 0 && (
        <div className="form-group">
          <label>Intellectual Lineage</label>
          <div className="ga-promoted-list">
            {[...node.graph_attributes.intellectual_lineage].map(v => typeof v === 'string' ? v : (v as { name?: string })?.name).filter((v): v is string => typeof v === 'string' && v.length > 0).sort((a, b) => a.localeCompare(b)).map((l, i) => (
              <LineageChip
                key={i}
                label={l}
                selected={expandedLineage === l}
                onSelect={() => setExpandedLineage(expandedLineage === l ? null : l)}
                onShowInfo={() => showAttributeInfo('intellectual_lineage', l)}
              />
            ))}
          </div>
          {expandedLineage && (
            <LineageInlineDetail name={expandedLineage} onClose={() => setExpandedLineage(null)} />
          )}
        </div>
      )}

      <div className="form-group">
        <label>
          Linked Nodes
          <FieldHelp text="POV-specific nodes that relate to this situation." />
        </label>
        <div className="chip-list">
          {(node.linked_nodes ?? []).map((id) => (
            <LinkedChip key={id} id={id} depth={chipDepth} readOnly={readOnly} onRemove={removeLinked} />
          ))}
        </div>
        {!readOnly && (
          <TypeaheadSelect
            options={allPovIds.filter(id => !(node.linked_nodes ?? []).includes(id))}
            onSelect={addLinked}
            placeholder="Search linked nodes..."
          />
        )}
      </div>

      <StakeholderSection nodeId={node.id} queryType="topic" />

    </div>
  );
}

interface SitResearchTabProps {
  researchText: string;
  setResearchText: (v: string) => void;
  researchCopied: boolean;
  handleResearchCopy: () => void;
  researchTextareaRef: RefObject<HTMLTextAreaElement | null>;
}

/** Research tab: editable research prompt with copy-to-clipboard. */
function SitResearchTab({ researchText, setResearchText, researchCopied, handleResearchCopy, researchTextareaRef }: SitResearchTabProps) {
  return (
    <div className="node-detail-research">
      <div className="node-detail-research-header">
        <span className="node-detail-research-desc">Research prompt for this situation. Edit as needed, then copy to clipboard.</span>
        <button
          className={`btn btn-sm${researchCopied ? '' : ' btn-ghost'}`}
          onClick={handleResearchCopy}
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

interface SitPovTabProps {
  node: SituationNode;
  activeTab: SitPov;
  readOnly?: boolean;
  editing: boolean;
  setEditing: (v: boolean) => void;
  err: ErrFn;
  update: UpdateFn;
  allPovIds: string[];
  addLinked: (id: string) => void;
  removeLinked: (id: string) => void;
  chipDepth: number;
}

/** POV tab (accelerationist/safetyist/skeptic): interpretation editor + supporting evidence. */
function SitPovTab({
  node, activeTab, readOnly, editing, setEditing, err, update,
  allPovIds, addLinked, removeLinked, chipDepth,
}: SitPovTabProps) {
  // Filter linked nodes by POV prefix for the supporting evidence sidebar
  const linkedByPov = (pov: string) => {
    const prefix = pov === 'accelerationist' ? 'acc-' : pov === 'safetyist' ? 'saf-' : 'skp-';
    return node.linked_nodes.filter(id => id.startsWith(prefix));
  };

  return (
    <div className="sit-pov-split">
      {/* Left: Interpretation */}
      <div className="sit-pov-interpretation">
        <h3 className="sit-pov-heading">{POV_TITLES[activeTab]}</h3>
        {(() => {
          const interp = node.interpretations[activeTab];
          const isBdi = typeof interp === 'object' && interp !== null && 'belief' in interp;
          if (isBdi) {
            const bdi = interp as { belief: string; desire: string; intention: string; summary: string };
            if (readOnly) {
              return (
                <div className="sit-pov-text sit-bdi-breakdown">
                  <div className="sit-bdi-summary">{bdi.summary}</div>
                  <div className="sit-bdi-row"><span className="sit-bdi-label">Belief:</span> {bdi.belief}</div>
                  <div className="sit-bdi-row"><span className="sit-bdi-label">Desire:</span> {bdi.desire}</div>
                  <div className="sit-bdi-row"><span className="sit-bdi-label">Intention:</span> {bdi.intention}</div>
                </div>
              );
            }
            // t/3888: patch only this POV — the store merges per POV, and spreading every POV
            // would also re-write any untouched legacy (flat) POV through the strict type.
            const updateBdiField = (field: 'summary' | 'belief' | 'desire' | 'intention', value: string) => {
              update({ interpretations: { [activeTab]: { ...bdi, [field]: value } } });
            };
            const bdiFields: { key: 'summary' | 'belief' | 'desire' | 'intention'; label: string }[] = [
              { key: 'summary', label: 'Summary' },
              { key: 'belief', label: 'Belief' },
              { key: 'desire', label: 'Desire' },
              { key: 'intention', label: 'Intention' },
            ];
            return (
              <>
                {/* t/3888: the save gate's refusal for this POV (names the empty fields). */}
                {err(`interpretations.${activeTab}`) && <div className="error-text">{err(`interpretations.${activeTab}`)}</div>}
                {!editing && (
                  <div className="situation-detail-bdi-view">
                    {bdiFields.map(({ key, label }) => (
                      <div key={key}>
                        <div className="situation-detail-bdi-field-label">
                          {label}
                        </div>
                        <div
                          className="situation-detail-bdi-field-value"
                          onClick={() => setEditing(true)}
                          onKeyDown={(e) => { if (e.key === 'Enter') setEditing(true); }}
                          tabIndex={0}
                          role="button"
                          aria-label={`Edit ${label}`}
                        >
                          {bdi[key] || <span className="situation-detail-bdi-empty">No {label.toLowerCase()} recorded</span>}
                        </div>
                      </div>
                    ))}
                    <div>
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={() => setEditing(true)}
                      >
                        Edit
                      </button>
                    </div>
                  </div>
                )}
                {editing && (
                  <>
                    <div className="sit-bdi-breakdown sit-bdi-edit">
                      <div className="form-group">
                        <label className="sit-bdi-field-label">Summary</label>
                        <HighlightedTextarea value={bdi.summary} onChange={(v) => updateBdiField('summary', v)} rows={2} />
                      </div>
                      <div className="form-group">
                        <label className="sit-bdi-field-label sit-bdi-label-belief">Belief</label>
                        <HighlightedTextarea value={bdi.belief} onChange={(v) => updateBdiField('belief', v)} rows={2} />
                      </div>
                      <div className="form-group">
                        <label className="sit-bdi-field-label sit-bdi-label-desire">Desire</label>
                        <HighlightedTextarea value={bdi.desire} onChange={(v) => updateBdiField('desire', v)} rows={2} />
                      </div>
                      <div className="form-group">
                        <label className="sit-bdi-field-label sit-bdi-label-intention">Intention</label>
                        <HighlightedTextarea value={bdi.intention} onChange={(v) => updateBdiField('intention', v)} rows={2} />
                      </div>
                    </div>
                    <div className="situation-detail-bdi-edit-actions">
                      <button className="btn btn-sm btn-primary" onClick={() => setEditing(false)}>Done</button>
                      <button className="btn btn-sm" onClick={() => setEditing(false)}>Cancel</button>
                    </div>
                  </>
                )}
              </>
            );
          }
          // Legacy flat (non-BDI) interpretation: read-only (t/3888). The free-text editor that
          // used to be here wrote flat prose back to disk — the source of five hand backfills.
          return (
            <div className={`form-group ${err(`interpretations.${activeTab}`) ? 'has-error' : ''}`}>
              <div className="sit-pov-text">{interpretationText(interp)}</div>
              <div className="sit-legacy-note">Not broken into belief, desire and intention — read-only.</div>
              {err(`interpretations.${activeTab}`) && <div className="error-text">{err(`interpretations.${activeTab}`)}</div>}
            </div>
          );
        })()}
      </div>

      {/* Right: Supporting Evidence (linked nodes for this POV) */}
      <div className="sit-pov-evidence">
        <h3
          className="sit-pov-evidence-heading"
          // eslint-disable-next-line local/no-inline-style -- dynamic: border color from active POV tab
          style={{ borderBottomColor: SIT_TABS.find(t => t.id === activeTab)?.color }}
        >Supporting Evidence</h3>
        <div className="sit-pov-evidence-list">
          {linkedByPov(activeTab).length > 0 ? (
            linkedByPov(activeTab).map((id) => (
              <LinkedChip key={id} id={id} depth={chipDepth} readOnly={readOnly} onRemove={removeLinked} />
            ))
          ) : (
            <EmptyState
              headline="No supporting evidence yet"
              direction={`Link a ${activeTab} node to ground this perspective.`}
            />
          )}
        </div>
        {!readOnly && (
          <TypeaheadSelect
            options={allPovIds.filter(id => {
              const prefix = activeTab === 'accelerationist' ? 'acc-' : activeTab === 'safetyist' ? 'saf-' : 'skp-';
              return id.startsWith(prefix) && !node.linked_nodes.includes(id);
            })}
            onSelect={addLinked}
            placeholder={`Add ${activeTab} node...`}
          />
        )}
      </div>
    </div>
  );
}

export function SituationDetail({ node, readOnly: readOnlyProp, onPin, onRelated, onDebate, chipDepth = 0 }: SituationDetailProps) {
  const taxStore = useTaxonomyStore();
  const { updateSituationNode, deleteSituationNode, validationErrors, getAllNodeIds, getAllConflictIds, runAttributeFilter, showAttributeInfo, getLabelForId, edgesFile, situations } = taxStore;
  const topic = useTopic();
  const authInfo = useAuthStatus();
  // t/1172: a reader who cannot write (anonymous, or a read-only principal) gets the reading view.
  const readOnly = useReadOnlyUnlessCanWrite(readOnlyProp);
  // Bookmark (Pin-for-comparison) controls are Advanced-view only (t/2826).
  const viewMode = usePreferencesStore(s => s.viewMode);
  const [descMode, setDescMode] = useDescriptionMode();
  const [showDelete, setShowDelete] = useState(false);
  const [activeTab, setActiveTab] = useState<SitTab>('overview');
  const [editing, setEditing] = useState(false);
  const [expandedLineage, setExpandedLineage] = useState<string | null>(null);
  const [researchText, setResearchText] = useState('');
  const [researchCopied, setResearchCopied] = useState(false);
  const researchTextareaRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  // Reset edit mode when switching tabs or nodes
  useEffect(() => {
    setEditing(false);
  }, [activeTab, node.id]);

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
      getGlobalRecorder()?.record({ type: 'system.error', component: 'situation-detail', level: 'warn', message: 'clipboard write failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    }
  };

  const allPovIds = getAllNodeIds().filter(id => nodeTypeFromId(id) !== 'situation');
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

  const update = (updates: SituationNodeUpdate) => {
    if (readOnly) return;
    updateSituationNode(node.id, updates);
  };

  const addLinked = (id: string) => {
    if (id && !node.linked_nodes.includes(id)) {
      update({ linked_nodes: [...node.linked_nodes, id] });
    }
  };

  const removeLinked = (id: string) => {
    update({ linked_nodes: node.linked_nodes.filter(n => n !== id) });
  };

  // Stored entity-name mentions for the situation's reading-flow text (t/1905 / t/1898 §4.2).
  // Reconstruct the FULL container so every field's offset basis is correct even for fields we
  // don't linkify (the HighlightedTextarea `description` path is deferred, matching NodeDetail
  // t/1898#5). Fetched only in the read-only reading context — the editor uses inputs, not links.
  //
  // Mention links route via useMentionRenderer -> setSelectedRef -> the app-level
  // GlobalDetailPaneHost (t/1987, on origin/main) co-mounted on every tab, so a click on any
  // surface (SituationsTab / PinnedPanel / SearchPreview / AttributeFilterPanel / shared
  // DetailPane) opens the entity in the shared pane — no dead clicks anywhere. MENTION_LINKS_LIVE
  // is retained as a documented kill-switch tied to that host invariant (t/1977).
  const MENTION_LINKS_LIVE: boolean = true;
  const mentionContainer = useMemo(
    () => reconstructNodeContainer(node),
    [node.label, node.description, node.plain_description],
  );
  // A null containerId fetches no mentions, so every field renders as plain text — the interim
  // guard simply withholds the container ref until MENTION_LINKS_LIVE flips (t/1987).
  const renderMentionField = useMentionRenderer(readOnly && MENTION_LINKS_LIVE ? `node:${node.id}` : null, mentionContainer);
  const labelContent: ReactNode = readOnly ? renderMentionField('label', node.label) : node.label;

  return (
    <div ref={formRef} className="sit-detail node-detail-tabbed">
      <SitHeader
        node={node}
        readOnly={readOnly}
        onDebate={onDebate}
        onPin={viewMode === 'advanced' ? onPin : undefined}
        err={err}
        hasErrors={hasErrors}
        update={update}
        labelContent={labelContent}
      />

      {/* Tab bar */}
      <div className="sit-detail-tabs">
        {SIT_TABS.filter(t => t.id !== 'attributes' || node.graph_attributes).map((tab) => (
          <button
            key={tab.id}
            className={`sit-detail-tab ${activeTab === tab.id ? 'sit-detail-tab-active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
            // eslint-disable-next-line local/no-inline-style -- dynamic: active tab color from tab.color
            style={activeTab === tab.id ? { color: tab.color, borderBottomColor: tab.color } : undefined}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="sit-detail-tab-content">
        {activeTab === 'overview' && (
          <SitOverviewTab
            node={node}
            readOnly={readOnly}
            descMode={descMode}
            setDescMode={setDescMode}
            err={err}
            update={update}
            updateSituationNode={updateSituationNode}
            expandedLineage={expandedLineage}
            setExpandedLineage={setExpandedLineage}
            showAttributeInfo={showAttributeInfo}
            allPovIds={allPovIds}
            addLinked={addLinked}
            removeLinked={removeLinked}
            chipDepth={chipDepth}
            renderMentionField={renderMentionField}
          />
        )}

        {activeTab === 'attributes' && node.graph_attributes && (
          <GraphAttributesPanel
            attrs={node.graph_attributes}
            onBadgeClick={runAttributeFilter}
            onShowAttributeInfo={showAttributeInfo}
            defaultOpen
          />
        )}

        {activeTab === 'sources' && (
          <SourcesPanel nodeId={node.id} />
        )}

        {activeTab === 'research' && (
          <SitResearchTab
            researchText={researchText}
            setResearchText={setResearchText}
            researchCopied={researchCopied}
            handleResearchCopy={handleResearchCopy}
            researchTextareaRef={researchTextareaRef}
          />
        )}

        {activeTab === 'debate' && (
          <SituationDebatePanel node={node} />
        )}

        {isPovTab(activeTab) && (
          <SitPovTab
            node={node}
            activeTab={activeTab}
            readOnly={readOnly}
            editing={editing}
            setEditing={setEditing}
            err={err}
            update={update}
            allPovIds={allPovIds}
            addLinked={addLinked}
            removeLinked={removeLinked}
            chipDepth={chipDepth}
          />
        )}
      </div>

      {showDelete && !readOnly && (() => {
        // t/3852: exhaustive, not sampled — computed fresh at dialog-open time so a stale
        // closure can't under-report after the user has been editing edges/situations.
        const danglingCounts = countDanglingReferences(node.id, campFiles(taxStore, topic).map(c => c.file), situations, edgesFile);
        return (
        <DeleteConfirmDialog
          itemLabel={node.label}
          danglingWarning={formatDanglingWarning(danglingCounts)}
          onConfirm={() => {
            deleteSituationNode(node.id);
            void api.logNodeDeletion({
              nodeId: node.id,
              pov: 'situations',
              label: node.label,
              user: authInfo?.user || '_anonymous', // AuthInfo is web-only; Electron falls back to '_anonymous' here (t/3859's writer can supplement with the OS username)
              danglingEdges: danglingCounts.edges,
              danglingSituationRefs: danglingCounts.situationRefs,
              danglingChildren: danglingCounts.children,
            });
            setShowDelete(false);
          }}
          onCancel={() => setShowDelete(false)}
        />
        );
      })()}
    </div>
  );
}

/** @deprecated Use SituationDetail */
export const CrossCuttingDetail = SituationDetail;
