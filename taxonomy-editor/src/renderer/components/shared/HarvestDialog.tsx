// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useEffect } from 'react';
import { POV_KEYS } from '@lib/debate/types';
import { api } from '@bridge';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useFeatureFlagStore } from '../../hooks/useFeatureFlags';
import { QbafClaimBadge } from '../taxonomy/QbafOverlay';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { triggerPovNodeRegeneration } from '../../utils/regeneratePlainDescription';
import { useDialog } from './useDialog'; // t/4909
import { resolveNodeId } from '../../hooks/useTaxonomyStore/superseded';
import type { Pov } from '../../types/taxonomy';
import { generateConflictSlug } from '../../utils/harvestUtils';
import type {
  HarvestConflictItem,
  HarvestSteelmanItem,
  HarvestDebateRefItem,
  HarvestVerdictItem,
  HarvestConceptItem,
  HarvestManifestItem,
} from '../../utils/harvestUtils';
import './HarvestDialog.css';
import { harvestFallbackDescription, harvestFallbackLabel } from './harvestVerbatimText'; // t/1226
import type { ConcessionUpdate, TaxonomyModification, TaxonomyProposal } from './harvestDialogTypes';
import {
  CONCESSION_THRESHOLD, checkedItemCount, collectAllNodeIds, collectExistingLabels, debateCandidates,
  fileCandidates, needsGenerationFor, nodeLabelFor, nothingToHarvest,
} from './harvestCandidates';
import { useHarvestGeneration } from './useHarvestGeneration';
import { HarvestActions, HarvestFrame, HarvestResult } from './HarvestDialogParts';

// --- Pure helpers ---

function resolveVerdictPrevails(
  prevails: string,
  activeDebate: { transcript: { type: string; metadata?: Record<string, unknown> }[] } | null,
): string {
  if (!/^C\d+$/.test(prevails)) return prevails;
  const synthEntry = activeDebate?.transcript.find(e => e.type === 'concluding');
  type ArgMap = { claim_id: string; claim: string; claimant: string }[];
  const argMap = (synthEntry?.metadata?.synthesis as { argument_map?: ArgMap } | undefined)?.argument_map;
  const claim = argMap?.find(c => c.claim_id === prevails);
  return claim ? `${claim.claimant}: "${claim.claim}"` : prevails;
}

// --- Apply helpers ---

type ApplyResult = { manifest: HarvestManifestItem; success: boolean };

async function applyConflictItem(
  item: HarvestConflictItem,
  debateId: string,
): Promise<ApplyResult> {
  if (!item.checked) {
    return { manifest: { type: 'conflict', action: 'created', id: item.id, status: 'rejected' }, success: false };
  }
  const faithfulText = harvestFallbackDescription(item); // t/1226: a verbatim may be an array of spans
  const conflictId = generateConflictSlug(item.generatedLabel || faithfulText, debateId);
  try {
    await api.harvestCreateConflict({
      claim_id: conflictId,
      claim_label: item.generatedLabel || harvestFallbackLabel(item),
      description: item.generatedDescription || faithfulText,
      status: 'open',
      linked_taxonomy_nodes: item.linkedNodes,
      instances: item.positions.map(p => ({
        doc_id: `debate:${debateId}`,
        stance: p.pover === item.positions[0]?.pover ? 'supports' : 'disputes',
        assertion: p.stance,
        date_flagged: new Date().toISOString().slice(0, 10),
      })),
      source: 'debate-harvest',
      source_debate_id: debateId,
    });
    return { manifest: { type: 'conflict', action: 'created', id: conflictId, status: 'applied' }, success: true };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: `Failed to create conflict ${conflictId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { manifest: { type: 'conflict', action: 'created', id: conflictId, status: 'rejected' }, success: false };
  }
}

async function applySteelmanItem(
  item: HarvestSteelmanItem,
  debateId: string,
): Promise<ApplyResult> {
  if (!item.checked || !item.proposedSteelman) {
    return { manifest: { type: 'steelman', action: 'updated', id: item.targetNodeId, status: 'rejected' }, success: false };
  }
  try {
    await api.harvestUpdateSteelman(item.targetNodeId, item.attackerPov, item.proposedSteelman);
    return { manifest: { type: 'steelman', action: 'updated', id: `${item.targetNodeId}:from_${item.attackerPov}`, status: 'applied' }, success: true };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: `Failed to update steelman for ${item.targetNodeId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { manifest: { type: 'steelman', action: 'updated', id: item.targetNodeId, status: 'rejected' }, success: false };
  }
}

async function applyDebateRefItem(
  item: HarvestDebateRefItem,
  debateId: string,
): Promise<ApplyResult> {
  if (!item.checked) {
    return { manifest: { type: 'debate_ref', action: 'added', id: item.nodeId, status: 'rejected' }, success: false };
  }
  try {
    await api.harvestAddDebateRef(item.nodeId, debateId);
    return { manifest: { type: 'debate_ref', action: 'added', id: item.nodeId, status: 'applied' }, success: true };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: `Failed to add debate ref for ${item.nodeId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { manifest: { type: 'debate_ref', action: 'added', id: item.nodeId, status: 'rejected' }, success: false };
  }
}

async function applyVerdictItem(
  item: HarvestVerdictItem,
  debateId: string,
): Promise<ApplyResult> {
  if (!item.checked) {
    return { manifest: { type: 'verdict', action: 'updated', id: item.id, status: 'rejected' }, success: false };
  }
  const conflictSlug = item.targetConflictId || generateConflictSlug(item.conflict, debateId);
  try {
    await api.harvestAddVerdict(conflictSlug, {
      prevails: item.prevails,
      criterion: item.criterion,
      rationale: item.rationale,
      what_would_change_this: item.whatWouldChange,
      source_debate_id: debateId,
      harvested_at: new Date().toISOString(),
    });
    return { manifest: { type: 'verdict', action: 'updated', id: conflictSlug, status: 'applied' }, success: true };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: `Failed to add verdict for ${conflictSlug}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { manifest: { type: 'verdict', action: 'updated', id: conflictSlug, status: 'rejected' }, success: false };
  }
}

async function applyConceptItem(
  item: HarvestConceptItem,
  debateId: string,
): Promise<ApplyResult> {
  if (!item.checked || !item.suggestedLabel) {
    const status = item.checked ? 'rejected' : 'rejected';
    return { manifest: { type: 'concept', action: 'queued', id: item.id, status }, success: false };
  }
  try {
    await api.harvestQueueConcept({
      label: item.suggestedLabel,
      description: item.suggestedDescription,
      suggested_pov: item.suggestedPov,
      suggested_category: item.suggestedCategory,
      source_debate_id: debateId,
      evidence: item.text,
    });
    return { manifest: { type: 'concept', action: 'queued', id: item.suggestedLabel, status: 'applied' }, success: true };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: `Failed to queue concept ${item.id}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { manifest: { type: 'concept', action: 'queued', id: item.id, status: 'rejected' }, success: false };
  }
}


/** Writes the suggested description onto the first POV node with that id, then asks for a fresh plain description. */
function applyDescriptionChange(item: TaxonomyModification, debateId: string): void {
  const store = useTaxonomyStore.getState();
  const pov: Pov | undefined = POV_KEYS.find(p => store[p]?.nodes?.find(n => n.id === item.nodeId));
  if (!pov) return;
  store.updatePovNode(pov, item.nodeId, { description: item.suggestedChange }, { source: 'debate_reflection', debateId, reason: item.rationale });
  triggerPovNodeRegeneration(pov, item.nodeId, item.suggestedChange, store.updatePovNode);
}

async function applyModificationItem(
  item: TaxonomyModification,
  debateId: string,
): Promise<ApplyResult> {
  const rejected: ApplyResult = { manifest: { type: 'modification', action: 'updated', id: item.nodeId, status: 'rejected' }, success: false };
  if (!item.checked || !item.suggestedChange) return rejected;
  if (item.modificationType !== 'refine_description') return rejected;
  try {
    applyDescriptionChange(item, debateId);
    return { manifest: { type: 'modification', action: 'updated', id: item.nodeId, status: 'applied' }, success: true };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: `Failed to apply modification to ${item.nodeId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return rejected;
  }
}

interface ApplySets {
  conflicts: HarvestConflictItem[];
  steelmans: HarvestSteelmanItem[];
  debateRefs: HarvestDebateRefItem[];
  verdicts: HarvestVerdictItem[];
  concepts: HarvestConceptItem[];
  modifications: TaxonomyModification[];
}

/** Applies every item, one at a time, in a fixed order; unchecked items come back rejected. */
async function applyAllItems(sets: ApplySets, debateId: string): Promise<{ manifest: HarvestManifestItem[]; successes: boolean[] }> {
  const manifest: HarvestManifestItem[] = [];
  const successes: boolean[] = [];
  const applyEach = async <T,>(items: T[], apply: (item: T, debateId: string) => Promise<ApplyResult>) => {
    for (const item of items) {
      const r = await apply(item, debateId);
      manifest.push(r.manifest);
      successes.push(r.success);
    }
  };
  await applyEach(sets.conflicts, applyConflictItem);
  await applyEach(sets.steelmans, applySteelmanItem);
  await applyEach(sets.debateRefs, applyDebateRefItem);
  await applyEach(sets.verdicts, applyVerdictItem);
  await applyEach(sets.concepts, applyConceptItem);
  await applyEach(sets.modifications, applyModificationItem);
  return { manifest, successes };
}


// --- Section components ---

interface ConflictSectionProps {
  conflicts: HarvestConflictItem[];
  setConflicts: React.Dispatch<React.SetStateAction<HarvestConflictItem[]>>;
}
function ConflictSection({ conflicts, setConflicts }: ConflictSectionProps) {
  if (conflicts.length === 0) return null;
  const toggleConflict = (id: string) =>
    setConflicts(prev => prev.map(c => c.id === id ? { ...c, checked: !c.checked } : c));
  return (
    <div className="harvest-section">
      <h3>Conflicts ({conflicts.filter(c => c.checked).length}/{conflicts.length})</h3>
      {conflicts.map(item => (
        <div key={item.id} className={`harvest-item ${item.checked ? 'harvest-item-checked' : ''}`}>
          <label className="harvest-item-header">
            <input type="checkbox" checked={item.checked} onChange={() => toggleConflict(item.id)} />
            <span className="harvest-item-title">{item.point}</span>
            {item.bdiLayer && <span className="harvest-badge">{item.bdiLayer}</span>}
            {item.resolvability && <span className="harvest-badge harvest-badge-muted">{item.resolvability.replace(/_/g, ' ')}</span>}
          </label>
          {item.checked && (
            <div className="harvest-item-body">
              {item.positions.map((p, i) => (
                <div key={i} className="harvest-position">
                  <strong>{p.pover}:</strong> {p.stance}
                </div>
              ))}
              {item.generatedLabel && (
                <div className="harvest-generated">
                  <label>Label: <input
                    value={item.generatedLabel}
                    onChange={e => setConflicts(prev => prev.map(c => c.id === item.id ? { ...c, generatedLabel: e.target.value } : c))}
                  /></label>
                  <label>Description: <textarea
                    value={item.generatedDescription || ''}
                    onChange={e => setConflicts(prev => prev.map(c => c.id === item.id ? { ...c, generatedDescription: e.target.value } : c))}
                    rows={5}
                  /></label>
                </div>
              )}
              {item.warnings.length > 0 && (
                <div className="harvest-warnings">
                  {item.warnings.map((w, i) => <div key={i} className="harvest-warning">{w}</div>)}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface SteelmanSectionProps {
  steelmans: HarvestSteelmanItem[];
  setSteelmans: React.Dispatch<React.SetStateAction<HarvestSteelmanItem[]>>;
}
function SteelmanSection({ steelmans, setSteelmans }: SteelmanSectionProps) {
  if (steelmans.length === 0) return null;
  const toggleSteelman = (id: string) =>
    setSteelmans(prev => prev.map(s => s.id === id ? { ...s, checked: !s.checked } : s));
  return (
    <div className="harvest-section">
      <h3>Steelman Refinements ({steelmans.filter(s => s.checked).length}/{steelmans.length})</h3>
      {steelmans.map(item => (
        <div key={item.id} className={`harvest-item ${item.checked ? 'harvest-item-checked' : ''}`}>
          <label className="harvest-item-header">
            <input type="checkbox" checked={item.checked} onChange={() => toggleSteelman(item.id)} />
            <span className="harvest-item-title">{item.targetNodeLabel}</span>
            <span className="harvest-badge">from {item.attackerPov}</span>
          </label>
          {item.checked && (
            <div className="harvest-item-body">
              {item.currentSteelman && (
                <div className="harvest-steelman-current">
                  <strong>Current:</strong> {item.currentSteelman}
                </div>
              )}
              {item.proposedSteelman ? (
                <div className="harvest-steelman-proposed">
                  <strong>Proposed:</strong>
                  <textarea
                    value={item.proposedSteelman}
                    onChange={e => setSteelmans(prev => prev.map(s => s.id === item.id ? { ...s, proposedSteelman: e.target.value } : s))}
                    rows={2}
                  />
                </div>
              ) : (
                <div className="harvest-steelman-source">
                  <strong>Source:</strong> {item.sourceExcerpt}
                </div>
              )}
              {item.warnings.length > 0 && (
                <div className="harvest-warnings">
                  {item.warnings.map((w, i) => <div key={i} className="harvest-warning">{w}</div>)}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface VerdictSectionProps {
  verdicts: HarvestVerdictItem[];
  setVerdicts: React.Dispatch<React.SetStateAction<HarvestVerdictItem[]>>;
  activeDebate: { transcript: { type: string; metadata?: Record<string, unknown> }[] } | null;
}
function VerdictSection({ verdicts, setVerdicts, activeDebate }: VerdictSectionProps) {
  if (verdicts.length === 0) return null;
  const toggleVerdict = (id: string) =>
    setVerdicts(prev => prev.map(v => v.id === id ? { ...v, checked: !v.checked } : v));
  return (
    <div className="harvest-section">
      <h3>Preference Verdicts ({verdicts.filter(v => v.checked).length}/{verdicts.length})</h3>
      {verdicts.map(item => (
        <div key={item.id} className={`harvest-item ${item.checked ? 'harvest-item-checked' : ''}`}>
          <label className="harvest-item-header">
            <input type="checkbox" checked={item.checked} onChange={() => toggleVerdict(item.id)} />
            <span className="harvest-item-title">{item.conflict}</span>
            <span className="harvest-badge">{item.criterion?.replace(/_/g, ' ')}</span>
          </label>
          {item.checked && (
            <div className="harvest-item-body">
              <div><strong>Prevails:</strong> {resolveVerdictPrevails(item.prevails, activeDebate)}</div>
              <div><strong>Rationale:</strong> {item.rationale}</div>
              {item.whatWouldChange && (
                <div><strong>Would change if:</strong> {item.whatWouldChange}</div>
              )}
              {item.warnings.length > 0 && (
                <div className="harvest-warnings">
                  {item.warnings.map((w, i) => <div key={i} className="harvest-warning">{w}</div>)}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface ConceptSectionProps {
  concepts: HarvestConceptItem[];
  setConcepts: React.Dispatch<React.SetStateAction<HarvestConceptItem[]>>;
}
function ConceptSection({ concepts, setConcepts }: ConceptSectionProps) {
  if (concepts.length === 0) return null;
  const toggleConcept = (id: string) =>
    setConcepts(prev => prev.map(c => c.id === id ? { ...c, checked: !c.checked } : c));
  return (
    <div className="harvest-section">
      <h3>New Concepts ({concepts.filter(c => c.checked).length}/{concepts.length})</h3>
      {concepts.map(item => (
        <div key={item.id} className={`harvest-item ${item.checked ? 'harvest-item-checked' : ''}`}>
          <label className="harvest-item-header">
            <input type="checkbox" checked={item.checked} onChange={() => toggleConcept(item.id)} />
            <span className="harvest-item-title">{item.text.slice(0, 100)}{item.text.length > 100 ? '...' : ''}</span>
            <span className="harvest-badge">{item.speaker}</span>
          </label>
          {item.checked && (
            <div className="harvest-item-body">
              {item.suggestedLabel ? (
                <div className="harvest-generated">
                  <label>Label: <input
                    value={item.suggestedLabel}
                    onChange={e => setConcepts(prev => prev.map(c => c.id === item.id ? { ...c, suggestedLabel: e.target.value } : c))}
                  /></label>
                  <label>Perspective:
                    <select value={item.suggestedPov} onChange={e => setConcepts(prev => prev.map(c => c.id === item.id ? { ...c, suggestedPov: e.target.value } : c))}>
                      <option value="accelerationist">Accelerationist</option>
                      <option value="safetyist">Safetyist</option>
                      <option value="skeptic">Skeptic</option>
                      <option value="situations">Situations</option>
                    </select>
                  </label>
                  <label>Category:
                    <select value={item.suggestedCategory} onChange={e => setConcepts(prev => prev.map(c => c.id === item.id ? { ...c, suggestedCategory: e.target.value } : c))}>
                      <option value="Desires">Desires</option>
                      <option value="Beliefs">Beliefs</option>
                      <option value="Intentions">Intentions</option>
                    </select>
                  </label>
                  <label>Description: <textarea
                    value={item.suggestedDescription}
                    onChange={e => setConcepts(prev => prev.map(c => c.id === item.id ? { ...c, suggestedDescription: e.target.value } : c))}
                    rows={3}
                  /></label>
                </div>
              ) : (
                <div className="harvest-steelman-source"><strong>Source claim:</strong> {item.text}</div>
              )}
              {item.warnings.length > 0 && (
                <div className="harvest-warnings">
                  {item.warnings.map((w, i) => <div key={i} className="harvest-warning">{w}</div>)}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface ProposalSectionProps {
  proposals: TaxonomyProposal[];
  setProposals: React.Dispatch<React.SetStateAction<TaxonomyProposal[]>>;
}
function ProposalSection({ proposals, setProposals }: ProposalSectionProps) {
  if (proposals.length === 0) return null;
  return (
    <div className="harvest-section">
      <h3>New Node Proposals ({proposals.filter(p => p.checked).length}/{proposals.length})</h3>
      {proposals.map((item, i) => (
        <div key={item.id} className={`harvest-item ${item.checked ? 'harvest-item-checked' : ''}`}>
          <label className="harvest-item-header">
            <input type="checkbox" checked={item.checked} onChange={() => setProposals(prev => prev.map((p, j) => j === i ? { ...p, checked: !p.checked } : p))} />
            <span className="harvest-item-title">{item.label || '(untitled)'}</span>
            <span className="harvest-badge">{item.pov}</span>
            <span className="harvest-badge">{item.category}</span>
          </label>
          {item.checked && (
            <div className="harvest-item-body">
              <div className="harvest-proposal-desc">{item.description}</div>
              <div className="harvest-proposal-rationale"><strong>Rationale:</strong> {item.rationale}</div>
              {item.sourceClaims.length > 0 && (
                <div className="harvest-proposal-claims">Source claims: {item.sourceClaims.join(', ')}</div>
              )}
              <div className="harvest-proposal-edit">
                <label>Label: <input value={item.label} onChange={e => setProposals(prev => prev.map((p, j) => j === i ? { ...p, label: e.target.value } : p))} /></label>
                <label>Description: <textarea value={item.description} rows={3} onChange={e => setProposals(prev => prev.map((p, j) => j === i ? { ...p, description: e.target.value } : p))} /></label>
                <label>Perspective: <select value={item.pov} onChange={e => setProposals(prev => prev.map((p, j) => j === i ? { ...p, pov: e.target.value } : p))}>
                  <option value="accelerationist">Accelerationist</option>
                  <option value="safetyist">Safetyist</option>
                  <option value="skeptic">Skeptic</option>
                  <option value="situations">Situations</option>
                </select></label>
                <label>Category: <select value={item.category} onChange={e => setProposals(prev => prev.map((p, j) => j === i ? { ...p, category: e.target.value } : p))}>
                  <option value="Beliefs">Beliefs</option>
                  <option value="Desires">Desires</option>
                  <option value="Intentions">Intentions</option>
                </select></label>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface ModificationSectionProps {
  modifications: TaxonomyModification[];
  setModifications: React.Dispatch<React.SetStateAction<TaxonomyModification[]>>;
}
function ModificationSection({ modifications, setModifications }: ModificationSectionProps) {
  if (modifications.length === 0) return null;
  return (
    <div className="harvest-section">
      <h3>Node Modifications ({modifications.filter(m => m.checked).length}/{modifications.length})</h3>
      {modifications.map((item, i) => (
        <div key={item.id} className={`harvest-item ${item.checked ? 'harvest-item-checked' : ''}`}>
          <label className="harvest-item-header">
            <input type="checkbox" checked={item.checked} onChange={() => setModifications(prev => prev.map((m, j) => j === i ? { ...m, checked: !m.checked } : m))} />
            <span className="harvest-item-title">{item.nodeLabel}</span>
            <span className="harvest-badge">{item.modificationType.replace(/_/g, ' ')}</span>
          </label>
          {item.checked && (
            <div className="harvest-item-body">
              <div><strong>Node:</strong> <code>{item.nodeId}</code></div>
              <div><strong>Suggested change:</strong> {item.suggestedChange}</div>
              <div><strong>Rationale:</strong> {item.rationale}</div>
              {item.sourceClaims.length > 0 && (
                <div className="harvest-proposal-claims">Source claims: {item.sourceClaims.join(', ')}</div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface ConcessionSectionProps {
  concessionUpdates: ConcessionUpdate[];
  setConcessionUpdates: React.Dispatch<React.SetStateAction<ConcessionUpdate[]>>;
}
function ConcessionSection({ concessionUpdates, setConcessionUpdates }: ConcessionSectionProps) {
  if (concessionUpdates.length === 0) return null;
  return (
    <div className="harvest-section">
      <h3>Concession-Driven Updates ({concessionUpdates.filter(c => c.checked).length}/{concessionUpdates.length})</h3>
      {concessionUpdates.map((item, i) => (
        <div key={item.id} className={`harvest-item ${item.checked ? 'harvest-item-checked' : ''}`}>
          <label className="harvest-item-header">
            <input type="checkbox" checked={item.checked} onChange={() => setConcessionUpdates(prev => prev.map((c, j) => j === i ? { ...c, checked: !c.checked } : c))} />
            <span className="harvest-item-title">{item.nodeLabel}</span>
            <span className={`harvest-badge harvest-badge-${item.updateType}`}>{item.updateType}</span>
            <span className="harvest-badge">{item.bdiLayer}</span>
          </label>
          {item.checked && (
            <div className="harvest-item-body">
              <div className="harvest-concession-node">
                <code>{item.nodeId}</code>: {item.nodeDescription.slice(0, 150)}{item.nodeDescription.length > 150 ? '...' : ''}
              </div>
              <div className="harvest-concession-score">
                Weighted score: {item.weightedScore.toFixed(1)} / {CONCESSION_THRESHOLD} across {item.distinctDebates} debate{item.distinctDebates !== 1 ? 's' : ''}
              </div>
              <div className="harvest-concession-evidence">
                <strong>Concession evidence:</strong>
                {item.concessions.map((c, ci) => (
                  <div key={ci} className="harvest-concession-entry">
                    <span className={`harvest-concession-type harvest-concession-type-${c.type}`}>{c.type}</span>
                    <span className="harvest-concession-speaker">{c.speaker} → {c.concededTo}</span>
                    <span className="harvest-concession-text">"{c.text.slice(0, 120)}{c.text.length > 120 ? '...' : ''}"</span>
                  </div>
                ))}
              </div>
              {item.updateType === 'retire' && (
                <div className="harvest-concession-warning">
                  Retiring this node will archive it. References from summaries, conflicts, and edges will be preserved but marked as referencing a retired node.
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// --- HarvestDialog interface ---

interface HarvestDialogProps {
  onClose: () => void;
  fileData?: Record<string, unknown>;
}

// --- Main component ---

export function HarvestDialog({ onClose, fileData }: HarvestDialogProps) {
  const activeDebate = useDebateStore(s => s.activeDebate);
  const taxState = useTaxonomyStore.getState();
  // t/4909: file-review mode renders inline, not as a modal overlay — active:false from the
  // start means useDialog's focus/Esc/trap behavior never engages (see its doc comment).
  const { dialogRef, titleId } = useDialog({ onCancel: onClose, active: !fileData });

  const [conflicts, setConflicts] = useState<HarvestConflictItem[]>([]);
  const [steelmans, setSteelmans] = useState<HarvestSteelmanItem[]>([]);
  const [debateRefs, setDebateRefs] = useState<HarvestDebateRefItem[]>([]);
  const [verdicts, setVerdicts] = useState<HarvestVerdictItem[]>([]);
  const [concepts, setConcepts] = useState<HarvestConceptItem[]>([]);
  const [proposals, setProposals] = useState<TaxonomyProposal[]>([]);
  const [modifications, setModifications] = useState<TaxonomyModification[]>([]);
  const [concessionUpdates, setConcessionUpdates] = useState<ConcessionUpdate[]>([]);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<{ applied: number; failed: number } | null>(null);

  const getNodeLabel = (id: string): string | null => nodeLabelFor(taxState, id);
  const allNodeIds = collectAllNodeIds(taxState);

  console.log('[HarvestDialog] Render — fileData:', !!fileData, 'activeDebate:', !!activeDebate,
    'conflicts:', conflicts.length, 'steelmans:', steelmans.length, 'verdicts:', verdicts.length, 'concepts:', concepts.length);

  useEffect(() => {
    console.log('[HarvestDialog] useEffect — fileData:', !!fileData, 'activeDebate id:', activeDebate?.id);
    if (fileData) {
      // File mode — use pre-computed harvest data directly
      const f = fileCandidates(fileData);
      console.log('[HarvestDialog] File mode — setting:', f.conflicts.length, 'conflicts,', f.steelmans.length, 'steelmans,', f.verdicts.length, 'verdicts,', f.concepts.length, 'concepts');
      setConflicts(f.conflicts);
      setSteelmans(f.steelmans);
      setVerdicts(f.verdicts);
      setConcepts(f.concepts);
      return;
    }
    if (!activeDebate) return;

    // Q-15: Pre-uncheck low-strength items when QBAF is enabled
    const qbafEnabled = useFeatureFlagStore.getState().flags['release-qbaf-analysis'] ?? false;
    const c = debateCandidates(activeDebate, taxState, getNodeLabel, allNodeIds, qbafEnabled);
    setConflicts(c.conflicts);
    setSteelmans(c.steelmans);
    setVerdicts(c.verdicts);
    setConcepts(c.concepts);
    setConcessionUpdates(c.concessionUpdates);
    if (c.synthesis) {
      setProposals(c.synthesis.proposals);
      setModifications(c.synthesis.modifications);
    }
  }, [activeDebate?.id, fileData]);


  // Fill in current steelman text from taxonomy store
  useEffect(() => {
    setSteelmans(prev => prev.map(s => {
      for (const pov of POV_KEYS) {
        const node = taxState[pov]?.nodes?.find(n => n.id === s.targetNodeId);
        if (node) {
          const sv = node.graph_attributes?.steelman_vulnerability;
          const current = typeof sv === 'string' ? sv :
            (sv as Record<string, string>)?.[`from_${s.attackerPov}`] || '';
          return { ...s, currentSteelman: current };
        }
      }
      return s;
    }));
  }, [steelmans.length]);

  const { generating, generateAll } = useHarvestGeneration({
    conflicts, steelmans, concepts, setConflicts, setSteelmans, setConcepts,
    allNodeIds, existingLabels: collectExistingLabels(taxState),
  });

  // Apply all checked items
  const handleApply = async () => {
    if (!activeDebate) return;
    setApplying(true);
    getGlobalRecorder()?.record({
      type: 'lifecycle', component: 'harvest', level: 'info', message: 'harvest.start',
      data: { debate_id: activeDebate.id, conflicts: conflicts.filter(c => c.checked).length, steelmans: steelmans.filter(s => s.checked).length, debate_refs: debateRefs.filter(r => r.checked).length, verdicts: verdicts.filter(v => v.checked).length, concepts: concepts.filter(c => c.checked).length },
    });

    const { manifest, successes } = await applyAllItems({ conflicts, steelmans, debateRefs, verdicts, concepts, modifications }, activeDebate.id);

    const applied = successes.filter(Boolean).length;
    const failed = successes.length - applied;

    await api.harvestSaveManifest({
      debate_id: activeDebate.id,
      debate_title: activeDebate.title,
      harvested_at: new Date().toISOString(),
      items: manifest,
    });

    setResult({ applied, failed });
    getGlobalRecorder()?.record({
      type: 'lifecycle', component: 'harvest', level: applied > 0 ? 'info' : 'warn', message: 'harvest.complete',
      data: { debate_id: activeDebate.id, applied, failed, manifest_items: manifest.length },
    });
    setApplying(false);
  };

  const checkedCount = checkedItemCount({ conflicts, steelmans, verdicts, concepts, modifications });
  const needsGeneration = needsGenerationFor(conflicts, steelmans, concepts);

  if (!activeDebate && !fileData) return null;

  const isEmpty = nothingToHarvest({ conflicts, steelmans, verdicts, concepts, proposals, modifications, concessionUpdates });

  return (
    <HarvestFrame isFileMode={!!fileData} onClose={onClose} dialogRef={dialogRef} titleId={titleId}>
      {result ? (
        <HarvestResult result={result} onClose={onClose} />
      ) : (
        <>
          <ConflictSection conflicts={conflicts} setConflicts={setConflicts} />
          <SteelmanSection steelmans={steelmans} setSteelmans={setSteelmans} />
          <VerdictSection verdicts={verdicts} setVerdicts={setVerdicts} activeDebate={activeDebate} />
          <ConceptSection concepts={concepts} setConcepts={setConcepts} />
          <ProposalSection proposals={proposals} setProposals={setProposals} />
          <ModificationSection modifications={modifications} setModifications={setModifications} />
          <ConcessionSection concessionUpdates={concessionUpdates} setConcessionUpdates={setConcessionUpdates} />

          {isEmpty && (
            <div className="harvest-empty">No harvestable findings in this debate. Run a synthesis first.</div>
          )}

          <HarvestActions
            needsGeneration={needsGeneration} generating={generating} applying={applying}
            checkedCount={checkedCount} onClose={onClose} onGenerate={generateAll} onApply={handleApply}
          />
        </>
      )}
    </HarvestFrame>
  );
}
