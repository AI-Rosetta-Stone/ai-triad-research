// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useStore } from '../store/useStore';
import { useTopic } from '../topic/TopicProvider';
import { initialExpandedPovs, emptyPovGroups, unmappedPovOrder } from '../topic/campViews';
import type { KeyPoint, PipelineSummary, GraphAttributes, TaxonomyNode } from '../types/types';
import { rankBySimilarity } from '../utils/similarity';
import type { SemanticResult } from '../utils/similarity';

// ── Lightweight DOLCE compliance check ──
function checkDolce(desc: string, pov?: string): { pass: boolean; issues: string[] } {
  if (!desc) return { pass: false, issues: ['No description'] };
  const issues: string[] = [];
  const isSituation = pov === 'situations';
  const genusRe = isSituation
    ? /^A\s+situation\s+(within|that|concept|in|where)\s+/i
    : /^An?\s+(Belief|Desire|Intention)\s+within\s+/i;
  if (!genusRe.test(desc.split('\n')[0]?.trim() ?? '')) {
    issues.push(isSituation ? 'Missing genus: "A situation that..."' : 'Missing genus: "A [B/D/I] within..."');
  }
  if (!/encompasses:/i.test(desc)) issues.push('Missing Encompasses clause');
  if (!/excludes:/i.test(desc)) issues.push('Missing Excludes clause');
  return { pass: issues.length === 0, issues };
}

import { POV_META } from '../../../../lib/electron-shared/povMeta';

const POV_CONFIG: Record<string, { label: string; colorVar: string; bgVar: string }> = {
  accelerationist: { label: POV_META.accelerationist.label, colorVar: `var(${POV_META.accelerationist.cssVar})`, bgVar: 'var(--bg-acc)' },
  safetyist:       { label: POV_META.safetyist.label,       colorVar: `var(${POV_META.safetyist.cssVar})`,       bgVar: 'var(--bg-saf)' },
  skeptic:         { label: POV_META.skeptic.label,          colorVar: `var(${POV_META.skeptic.cssVar})`,         bgVar: 'var(--bg-skp)' },
  situations:      { label: POV_META.situations.label,       colorVar: 'var(--text-secondary)',                   bgVar: 'var(--bg-secondary)' },
};

const STANCE_LABELS: Record<string, string> = {
  strongly_aligned: 'Strongly Aligned',
  aligned: 'Aligned',
  neutral: 'Neutral',
  opposed: 'Opposed',
  strongly_opposed: 'Strongly Opposed',
};

interface GroupedPoint {
  docId: string;
  docTitle: string;
  index: number;
  keyPoint: KeyPoint;
  stance: string;
  sortLabel: string;
}

interface AggregatedClaim {
  docId: string;
  docTitle: string;
  claim: string;
  doc_position: string;
  potential_conflict_id: string | null;
}

interface AggregatedUnmapped {
  docId: string;
  docTitle: string;
  sourceIndex: number;
  concept: string;
  suggested_label?: string;
  suggested_description?: string;
  suggested_pov: string;
  suggested_category: string;
  reason: string;
  resolved_node_id?: string;
  'Accelerationist Interpretation'?: string;
  'Safetyist Interpretation'?: string;
  'Skeptic Interpretation'?: string;
}

const GA_LABELS: Record<string, string> = {
  epistemic_type: 'Epistemic Type',
  rhetorical_strategy: 'Rhetorical Strategy',
  assumes: 'Assumptions',
  falsifiability: 'Falsifiability',
  audience: 'Audience',
  emotional_register: 'Emotional Register',
  intellectual_lineage: 'Intellectual Lineage',
  steelman_vulnerability: 'Steelman Vulnerability',
};

const GA_BADGE_COLORS: Record<string, string> = {
  normative_prescription: '#7c3aed', empirical_claim: '#2563eb', definitional: '#0891b2',
  strategic_recommendation: '#059669', predictive: '#d97706', interpretive_lens: '#be185d',
  high: '#16a34a', medium: '#ca8a04', low: '#dc2626',
  urgent: '#dc2626', measured: '#2563eb', optimistic: '#16a34a', cautionary: '#d97706',
  defiant: '#be185d', pragmatic: '#475569', alarmed: '#ef4444', dismissive: '#64748b',
  aspirational: '#7c3aed',
};

function fmtVal(v: string) { return v.replace(/_/g, ' '); }

function NodeChipMeta({ kp, isWarning, warningTooltip, onOverride, taxonomy }: {
  kp: KeyPoint;
  isWarning: boolean;
  warningTooltip: string;
  onOverride: (nodeId: string) => void;
  taxonomy: Record<string, TaxonomyNode>;
}) {
  const [candidatesOpen, setCandidatesOpen] = useState(false);
  const hasCandidates = (kp.taxonomy_node_candidates?.length ?? 0) > 0;

  return (
    <>
      {kp.retrieval_confidence !== undefined && (
        <span
          className="kp-confidence-badge"
          title={isWarning ? warningTooltip : undefined}
        >
          {Math.round(kp.retrieval_confidence * 100)}%
        </span>
      )}
      {hasCandidates && (
        <button
          className="kp-candidates-toggle"
          onClick={(e) => { e.stopPropagation(); setCandidatesOpen(v => !v); }}
          title={candidatesOpen ? 'Hide alternatives' : 'Show alternative nodes'}
        >
          {candidatesOpen ? '▴' : '▾'} alts
        </button>
      )}
      {candidatesOpen && (
        <div className="kp-candidates-list">
          {(kp.taxonomy_node_candidates ?? []).slice(0, 3).map(c => (
            <button
              key={c.id}
              className="kp-candidate-btn"
              onClick={(e) => { e.stopPropagation(); onOverride(c.id); setCandidatesOpen(false); }}
            >
              <span className="kp-candidate-score">{Math.round(c.score * 100)}%</span>
              <span className="kp-candidate-id">{c.id}</span>
              <span className="kp-candidate-label">{taxonomy[c.id]?.label ?? c.label}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function GaBadge({ value }: { value: string }) {
  const c = GA_BADGE_COLORS[value] || '#475569';
  return <span className="ga-sv-badge" style={{ borderColor: c, color: c }}>{fmtVal(value)}</span>;
}

function BadgeAttribute({ label, value }: { label: string; value?: string }) {
  return (
    <>
      {value && (
        <div className="ga-sv-row">
          <span className="ga-sv-label">{label}</span>
          <span className="ga-sv-val">{value.split(',').map(s => <GaBadge key={s.trim()} value={s.trim()} />)}</span>
        </div>
      )}
    </>
  );
}

function ListAttribute({ label, items }: { label: string; items?: string[] }) {
  return (
    <>
      {items && items.length > 0 && (
        <div className="ga-sv-row ga-sv-row-full">
          <span className="ga-sv-label">{label}</span>
          <ul className="ga-sv-list">{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
        </div>
      )}
    </>
  );
}

function SteelmanAttribute({ value }: { value: GraphAttributes['steelman_vulnerability'] }) {
  return (
    <>
      {value && (
        <div className="ga-sv-row ga-sv-row-full">
          <span className="ga-sv-label">{GA_LABELS.steelman_vulnerability}</span>
          <div className="ga-sv-steelman">{typeof value === 'string' ? value : (
            <>{Object.entries(value).filter(([,v]) => v).map(([k,v]) => (
              <div key={k}><strong>{k.replace('from_', '')}:</strong> {v as string}</div>
            ))}</>
          )}</div>
        </div>
      )}
    </>
  );
}

function PolicyActionsAttribute({ actions }: { actions: GraphAttributes['policy_actions'] }) {
  return (
    <>
      {actions && actions.length > 0 && (
        <div className="ga-sv-row ga-sv-row-full">
          <span className="ga-sv-label">Policy Actions ({actions.length})</span>
          <ul className="ga-sv-policy-list">
            {actions.map((pa, i) => (
              <li key={i} className="ga-sv-policy-item">
                {pa.policy_id && <span className="ga-sv-policy-id">{pa.policy_id}</span>}
                <span className="ga-sv-policy-action">{pa.action}</span>
                {pa.framing && <span className="ga-sv-policy-framing">{pa.framing}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function GraphAttrBlock({ attrs }: { attrs: GraphAttributes }) {
  return (
    <div className="ga-sv-grid">
      <BadgeAttribute label={GA_LABELS.epistemic_type} value={attrs.epistemic_type} />
      <BadgeAttribute label={GA_LABELS.rhetorical_strategy} value={attrs.rhetorical_strategy} />
      <BadgeAttribute label={GA_LABELS.falsifiability} value={attrs.falsifiability} />
      <BadgeAttribute label={GA_LABELS.audience} value={attrs.audience} />
      <BadgeAttribute label={GA_LABELS.emotional_register} value={attrs.emotional_register} />
      <ListAttribute label={GA_LABELS.assumes} items={attrs.assumes} />
      <ListAttribute label={GA_LABELS.intellectual_lineage} items={attrs.intellectual_lineage} />
      <SteelmanAttribute value={attrs.steelman_vulnerability} />
      <PolicyActionsAttribute actions={attrs.policy_actions} />
    </div>
  );
}

const ENRICHMENT_LABELS: Record<string, string> = {
  source_linking: 'Source',
  parent_placement: 'Hierarchy',
  attribute_extraction: 'Attributes',
  edge_discovery: 'Edges',
};

const ENRICHMENT_ICONS: Record<string, string> = {
  pending: '\u25CB',   // ○
  running: '\u21BB',   // ↻
  done: '\u2713',      // ✓
  failed: '\u2717',    // ✗
  skipped: '\u2013',   // –
};

function EnrichmentProgress({ nodeId }: { nodeId: string }) {
  const enrichment = useStore(s => s.enrichment.get(nodeId));
  if (!enrichment) return null;

  const doneCount = enrichment.steps.filter(s => s.status === 'done').length;
  const total = enrichment.steps.length;
  const allDone = enrichment.steps.every(s => s.status === 'done' || s.status === 'skipped' || s.status === 'failed');
  const anyRunning = enrichment.steps.some(s => s.status === 'running');

  return (
    <div className="enrichment-progress" style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px' }}>
      <span style={{ marginRight: '6px' }}>{allDone ? 'Enriched' : anyRunning ? 'Enriching' : 'Queued'}:</span>
      {enrichment.steps.map((s) => {
        const icon = ENRICHMENT_ICONS[s.status];
        const color = s.status === 'done' ? 'var(--color-success, green)'
          : s.status === 'failed' ? 'var(--color-error, red)'
          : s.status === 'running' ? 'var(--color-info, #2196F3)'
          : 'var(--text-tertiary, #999)';
        return (
          <span key={s.step} title={s.error || ENRICHMENT_LABELS[s.step]} style={{ marginRight: '8px', color }}>
            <span style={{ marginRight: '2px' }}>{icon}</span>
            {ENRICHMENT_LABELS[s.step]}
          </span>
        );
      })}
      {allDone && <span style={{ marginLeft: '4px' }}>({doneCount}/{total})</span>}
    </div>
  );
}

function buildComparisonPrompt(uc: AggregatedUnmapped, item: SemanticResult & { node: TaxonomyNode }): string {
  return `I have an unmapped concept from a document analysis and a similar existing taxonomy node. Compare them in detail and help me decide whether the unmapped concept should be added as a new node or if the existing node already covers it.

UNMAPPED CONCEPT:
- Label: "${uc.suggested_label || uc.concept}"
- Description: ${uc.suggested_description || uc.concept}
- POV: ${uc.suggested_pov}, Category: ${uc.suggested_category}

EXISTING TAXONOMY NODE (${item.id}):
- Label: "${item.node.label}"
- Description: ${item.node.description}
- Category: ${item.node.category}

Write 3-5 sentences covering:
1. What specific aspect does each concept focus on?
2. What does the unmapped concept capture that the existing node does not (or vice versa)?
3. Your recommendation: should the unmapped concept be added as a new node, merged into the existing one, or skipped?`;
}

function parseComparisonResponse(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return raw;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed.comparison || parsed.response || parsed.text || parsed.answer || Object.values(parsed)[0] as string || raw;
  } catch { /* telemetry — silent by design */ return raw; }
}

function SimilarItemRow({ item, uc }: { item: SemanticResult & { node: TaxonomyNode }; uc: AggregatedUnmapped }) {
  const aiModel = useStore(s => s.aiModel);
  const [comparison, setComparison] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);

  const runCompare = useCallback(async () => {
    if (comparison) { setComparison(null); return; }
    setComparing(true);
    try {
      const systemPrompt = 'You are an AI taxonomy analyst helping decide whether an unmapped concept should be added to an existing taxonomy. Write a detailed comparison in plain prose — no JSON, no markdown formatting, no single-word answers. Always explain your reasoning.';
      const raw = await window.electronAPI.generateContent(systemPrompt, buildComparisonPrompt(uc, item), aiModel);
      setComparison(parseComparisonResponse(raw));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'key-points',
        level: 'error',
        message: 'Taxonomy comparison generation failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      setComparison(`Error: ${err instanceof Error ? err.message : String(err)}`);
    }
    setComparing(false);
  }, [item, uc, aiModel, comparison]);

  return (
    <div className="unmapped-similar-item">
      <div className="unmapped-similar-header">
        <span className="unmapped-similar-score">{Math.round(item.score * 100)}%</span>
        <span className="unmapped-similar-id">{item.id}</span>
        <span className="unmapped-similar-label">{item.node.label}</span>
        <button
          className="unmapped-compare-btn"
          onClick={runCompare}
          disabled={comparing}
        >
          {comparing ? 'Comparing...' : comparison ? 'Hide' : 'Compare'}
        </button>
      </div>
      <div className="unmapped-similar-desc">{item.node.description.split(/\s*Encompasses:|Excludes:/)[0].trim()}</div>
      {comparison && (
        <div className="unmapped-compare-result">{comparison}</div>
      )}
    </div>
  );
}

function buildDolceFixPrompt(uc: AggregatedUnmapped, desc: string): string {
  const isSituation = uc.suggested_pov === 'situations';
  const category = uc.suggested_category || 'Beliefs';
  const pov = uc.suggested_pov || 'skeptic';
  return `Rewrite this taxonomy node description into DOLCE genus-differentia format.

CURRENT DESCRIPTION:
"${desc}"

LABEL: "${uc.suggested_label || ''}"
CATEGORY: ${category}
POV: ${pov}

REQUIRED FORMAT — exactly 3 parts:
${isSituation
  ? 'Line 1: "A situation that [ONE distinguishing concept]."'
  : `Line 1: "A ${category.replace(/s$/, '')} within ${pov} discourse that [ONE distinguishing concept]."`}
Line 2: "Encompasses: [3-5 concrete sub-themes as comma-separated list]."
Line 3: "Excludes: [2-3 neighboring concepts this node is NOT about]."

RULES:
- The differentia states WHAT the position IS, not WHY it is correct
- No causal connectors: do NOT use "rendering", "thereby", "thus", "therefore"
- Encompasses items should be at the same abstraction level
- Excludes items should be named neutrally without editorial

Return ONLY the rewritten description text (no JSON, no markdown, no explanation).`;
}

function applyDolceFix(raw: string, uc: AggregatedUnmapped, setFixedDescription: (value: string) => void): void {
  const cleaned = raw.replace(/^["']|["']$/g, '').replace(/^```[\s\S]*?```$/gm, '').trim();
  if (cleaned && /encompasses:/i.test(cleaned) && /excludes:/i.test(cleaned)) {
    setFixedDescription(cleaned);
    uc.suggested_description = cleaned;
  } else {
    setFixedDescription(cleaned || 'Fix failed — response did not include Encompasses/Excludes');
  }
}

interface AddResult { success: boolean; nodeId?: string; error?: string }

function UnmappedActionsMenu({ menuRef, result, adding, onAdd, onViewSimilar, onPotentialEdges }: {
  menuRef: React.RefObject<HTMLDivElement | null>; result: AddResult | null; adding: boolean;
  onAdd: () => void; onViewSimilar: () => void; onPotentialEdges: () => void;
}) {
  return (
    <div ref={menuRef} className="unmapped-popup">
      {!result?.success && (
        <button className="unmapped-popup-item" onClick={onAdd} disabled={adding}>
          {adding ? 'Adding...' : 'Add to Taxonomy'}
        </button>
      )}
      <button className="unmapped-popup-item" onClick={onViewSimilar}>View Similar</button>
      <button className="unmapped-popup-item" onClick={onPotentialEdges}>Show Potential Edges</button>
      {result?.success && (
        <div className="unmapped-popup-success">Added as {result.nodeId}<EnrichmentProgress nodeId={result.nodeId!} /></div>
      )}
      {result && !result.success && <div className="unmapped-popup-error">{result.error || 'Failed'}</div>}
    </div>
  );
}

function DolceStatus({ desc, pov, onFix, fixing }: { desc: string; pov: string; onFix: () => void; fixing: boolean }) {
  const dolce = checkDolce(desc, pov);
  return (
    <div style={{ marginTop: 4, fontSize: '0.7rem', display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{
        display: 'inline-block', padding: '1px 6px', borderRadius: 3, fontWeight: 600, fontSize: '0.6rem',
        color: dolce.pass ? '#16a34a' : '#dc2626', background: dolce.pass ? 'rgba(22,163,74,0.1)' : 'rgba(220,38,38,0.1)',
      }}>{dolce.pass ? '✓ DOLCE' : '✗ DOLCE'}</span>
      {!dolce.pass && <span style={{ color: '#dc2626', fontSize: '0.65rem' }}>{dolce.issues.join(' · ')}</span>}
      {!dolce.pass && (
        <button onClick={onFix} disabled={fixing} style={{
          padding: '1px 8px', borderRadius: 3, border: '1px solid #f59e0b', background: 'rgba(245,158,11,0.1)',
          color: '#f59e0b', fontSize: '0.6rem', fontWeight: 600, cursor: fixing ? 'wait' : 'pointer',
        }}>{fixing ? 'Fixing...' : 'Fix DOLCE'}</button>
      )}
    </div>
  );
}

function SituationInterpretations({ uc }: { uc: AggregatedUnmapped }) {
  return (
    <>
      {uc.suggested_pov === 'situations' && (
        <div className="unmapped-interpretations">
          {uc['Accelerationist Interpretation'] && (
            <div className="unmapped-interp">
              <span className="unmapped-interp-label" style={{ color: 'var(--color-acc)' }}>Accelerationist:</span>
              <span className="unmapped-interp-text">{uc['Accelerationist Interpretation']}</span>
            </div>
          )}
          {uc['Safetyist Interpretation'] && (
            <div className="unmapped-interp">
              <span className="unmapped-interp-label" style={{ color: 'var(--color-saf)' }}>Safetyist:</span>
              <span className="unmapped-interp-text">{uc['Safetyist Interpretation']}</span>
            </div>
          )}
          {uc['Skeptic Interpretation'] && (
            <div className="unmapped-interp">
              <span className="unmapped-interp-label" style={{ color: 'var(--color-skp)' }}>Skeptic:</span>
              <span className="unmapped-interp-text">{uc['Skeptic Interpretation']}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function SimilarItemsSection({ uc, loading, expanded, items, onToggle }: {
  uc: AggregatedUnmapped; loading: boolean; expanded: boolean;
  items: (SemanticResult & { node: TaxonomyNode })[] | null; onToggle: () => void;
}) {
  return (
    <>
      <button className="unmapped-similar-toggle" onClick={(e) => { e.stopPropagation(); onToggle(); }}>
        {loading ? 'Loading...' : expanded ? '▼ Similar POV Items' : '▶ Similar POV Items'}
      </button>
      {expanded && items && (
        <div className="unmapped-similar-list" onClick={(e) => e.stopPropagation()}>
          {items.length === 0 ? <div className="unmapped-similar-empty">No similar items found</div>
            : items.map(item => <SimilarItemRow key={item.id} item={item} uc={uc} />)}
        </div>
      )}
    </>
  );
}

function UnmappedCard({ uc, index, onSelect }: { uc: AggregatedUnmapped; index: number; onSelect: () => void }) {
  const topic = useTopic();
  const addToTaxonomyIn = useStore(s => s.addToTaxonomyIn);
  const runSimilarSearch = useStore(s => s.runSimilarSearch);
  const runPotentialEdges = useStore(s => s.runPotentialEdges);
  const taxonomy = useStore(s => s.taxonomy);
  const embeddingCache = useStore(s => s.embeddingCache);
  const [menuOpen, setMenuOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<{ success: boolean; nodeId?: string; error?: string } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [similarExpanded, setSimilarExpanded] = useState(false);
  const [similarItems, setSimilarItems] = useState<(SemanticResult & { node: TaxonomyNode })[] | null>(null);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [fixingDolce, setFixingDolce] = useState(false);
  const [fixedDescription, setFixedDescription] = useState<string | null>(null);
  const aiModel = useStore(s => s.aiModel);

  const handleFixDolce = useCallback(async () => {
    const desc = fixedDescription ?? uc.suggested_description;
    if (!desc) return;
    setFixingDolce(true);
    try {
      const raw = await window.electronAPI.generateContent(
        'You are a taxonomy editor specializing in DOLCE-compliant ontological descriptions.',
        buildDolceFixPrompt(uc, desc),
        aiModel,
      );
      applyDolceFix(raw, uc, setFixedDescription);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'key-points',
        level: 'error',
        message: 'DOLCE description fix failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      console.error('DOLCE fix failed:', err);
    } finally {
      setFixingDolce(false);
    }
  }, [uc, fixedDescription, aiModel]);

  const loadSimilar = useCallback(async () => {
    if (similarItems) { setSimilarExpanded(v => !v); return; }
    setSimilarExpanded(true);
    setSimilarLoading(true);
    try {
      let cache = embeddingCache;
      if (cache.size === 0) {
        const loaded = await window.electronAPI.loadEmbeddings();
        if (loaded && Object.keys(loaded).length > 0) {
          cache = new Map<string, number[]>(Object.entries(loaded));
          useStore.setState({ embeddingCache: cache });
        }
      }
      if (cache.size === 0) { setSimilarItems([]); setSimilarLoading(false); return; }
      const queryText = `${uc.suggested_label || uc.concept}: ${uc.suggested_description || uc.concept}`;
      const queryVector = await window.electronAPI.computeQueryEmbedding(queryText);
      const results = rankBySimilarity(queryVector, cache, 0.3, 3);
      const withNodes = results
        .map(r => ({ ...r, node: taxonomy[r.id] }))
        .filter(r => r.node);
      setSimilarItems(withNodes);
    } catch { /* telemetry — silent by design */ setSimilarItems([]); }
    setSimilarLoading(false);
  }, [uc, taxonomy, embeddingCache, similarItems]);

  // Close menu on outside click
  useEffect(() => {
    if (!menuOpen) return;
    function handleClick(e: MouseEvent) {
      if (
        menuRef.current && !menuRef.current.contains(e.target as Node) &&
        btnRef.current && !btnRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [menuOpen]);

  const handleAdd = useCallback(async () => {
    setAdding(true);
    setResult(null);
    const label = uc.suggested_label || uc.concept.slice(0, 80);
    const description = uc.suggested_description || uc.concept;
    const interpretations = uc.suggested_pov === 'situations'
      ? {
          accelerationist: uc['Accelerationist Interpretation'] || '',
          safetyist: uc['Safetyist Interpretation'] || '',
          skeptic: uc['Skeptic Interpretation'] || '',
        }
      : undefined;
    const res = await addToTaxonomyIn(topic, uc.suggested_pov, uc.suggested_category, label, description, interpretations, uc.docId, uc.sourceIndex);
    setResult(res);
    setAdding(false);
    if (res.success) {
      // Keep menu open longer so user can see enrichment progress
      setTimeout(() => setMenuOpen(false), 8000);
    }
  }, [uc, topic, addToTaxonomyIn]);

  return (
    <div key={`unmapped-${uc.docId}-${index}`} className={`unmapped-card clickable${uc.resolved_node_id ? ' unmapped-resolved' : ''}`} onClick={onSelect}>
      <div className="unmapped-card-header">
        {uc.resolved_node_id && (
          <div className="unmapped-resolved-badge" title={`Added as ${uc.resolved_node_id}`}>
            Mapped to {uc.resolved_node_id}
          </div>
        )}
        {uc.suggested_label && (
          <div className="unmapped-label">{uc.suggested_label}</div>
        )}
        <div className="unmapped-actions">
          <button
            ref={btnRef}
            className="unmapped-menu-btn"
            onClick={(e) => { e.stopPropagation(); setMenuOpen(v => !v); }}
            title="Actions"
          >
            {'\u22EE'}
          </button>
          {menuOpen && (
            <UnmappedActionsMenu
              menuRef={menuRef} result={result} adding={adding} onAdd={handleAdd}
              onViewSimilar={() => {
                runSimilarSearch(uc.suggested_label || uc.concept, uc.suggested_description || uc.concept);
                setMenuOpen(false);
              }}
              onPotentialEdges={() => {
                runPotentialEdges({
                  label: uc.suggested_label || uc.concept.slice(0, 80),
                  description: uc.suggested_description || uc.concept,
                  pov: uc.suggested_pov,
                  category: uc.suggested_category,
                });
                setMenuOpen(false);
              }}
            />
          )}
        </div>
      </div>
      <div className="unmapped-concept">{uc.concept}</div>
      {(fixedDescription ?? uc.suggested_description) && (
        <div className="unmapped-description">
          {fixedDescription ?? uc.suggested_description}
          <DolceStatus
            desc={fixedDescription ?? uc.suggested_description ?? ''}
            pov={uc.suggested_pov} onFix={handleFixDolce} fixing={fixingDolce}
          />
        </div>
      )}
      <SituationInterpretations uc={uc} />
      <div className="unmapped-meta">
        <span className="unmapped-source">{uc.docTitle}</span>
        <span className="unmapped-pov">{uc.suggested_pov}</span>
        <span className="unmapped-category">{uc.suggested_category}</span>
      </div>
      <div className="unmapped-reason">{uc.reason}</div>
      <SimilarItemsSection
        uc={uc} loading={similarLoading} expanded={similarExpanded} items={similarItems} onToggle={loadSimilar}
      />
    </div>
  );
}

interface DocGroup {
  docId: string;
  docTitle: string;
  fragments: FragmentGroup[];
}

interface FragmentGroup {
  excerptContext: string;
  points: Array<{
    pov: string;
    index: number;
    keyPoint: KeyPoint;
    stance: string;
    taxNode: { id: string; category: string; label: string; description: string; graph_attributes?: GraphAttributes } | null;
  }>;
}

interface SelectedPoint { docId: string; pov: string; index: number }
type PointConfig = (typeof POV_CONFIG)[string];

function isPointSelected(selected: SelectedPoint | null, docId: string, pov: string, index: number): boolean {
  return selected?.docId === docId && selected?.pov === pov && selected?.index === index;
}

function getPovPointMeta(gp: GroupedPoint, pov: string, overrides: Map<string, string>, taxonomy: Record<string, TaxonomyNode>) {
  const overrideKey = `${gp.docId}-${pov}-${gp.index}`;
  const effectiveNodeId = overrides.get(overrideKey) ?? gp.keyPoint.taxonomy_node_id;
  const hasCandidates = (gp.keyPoint.taxonomy_node_candidates?.length ?? 0) > 0;
  return {
    overrideKey,
    effectiveNodeId,
    hasCandidates,
    taxNode: effectiveNodeId ? taxonomy[effectiveNodeId] : null,
    isWarning: gp.keyPoint.retrieval_low_confidence === true || (!effectiveNodeId && hasCandidates),
    warningTooltip: gp.keyPoint.veto_reason ?? 'Low retrieval confidence — verify this mapping',
  };
}

function PovTaxonomyLabels({ effectiveNodeId, hasCandidates, taxNode, warningTooltip, showAttrs, onToggleAttrs }: {
  effectiveNodeId: string | null | undefined; hasCandidates: boolean; taxNode: TaxonomyNode | null;
  warningTooltip: string; showAttrs: boolean; onToggleAttrs: () => void;
}) {
  return (
    <>
      {!effectiveNodeId && hasCandidates && <span className="kp-unassigned-chip" title={warningTooltip}>Unassigned</span>}
      {taxNode && (
        <>
          <span className="kp-taxonomy-id">{taxNode.id}</span>
          <span className="kp-taxonomy-label">{taxNode.label}</span>
          {taxNode.graph_attributes && (
            <button className="kp-desc-toggle" onClick={(e) => { e.stopPropagation(); onToggleAttrs(); }} title={showAttrs ? 'Hide graph attributes' : 'Show graph attributes'}>
              {showAttrs ? '▴' : '▾'} attrs
            </button>
          )}
        </>
      )}
      {!taxNode && effectiveNodeId && (
        <><span className="kp-taxonomy-id">{effectiveNodeId}</span><span className="kp-taxonomy-label kp-taxonomy-unknown">Unknown node</span></>
      )}
    </>
  );
}

function PovTaxonomyDetails({ gp, meta, visibleAttrs, onToggleAttrs, onOverride, taxonomy }: {
  gp: GroupedPoint; meta: ReturnType<typeof getPovPointMeta>; visibleAttrs: boolean;
  onToggleAttrs: () => void; onOverride: (nodeId: string) => void; taxonomy: Record<string, TaxonomyNode>;
}) {
  const { effectiveNodeId, hasCandidates, taxNode, isWarning, warningTooltip } = meta;
  return (
    <>
      {(effectiveNodeId || hasCandidates) && (
        <div className={`kp-taxonomy${isWarning ? ' kp-chip-warning' : ''}`}>
          <PovTaxonomyLabels
            effectiveNodeId={effectiveNodeId} hasCandidates={hasCandidates} taxNode={taxNode}
            warningTooltip={warningTooltip} showAttrs={visibleAttrs} onToggleAttrs={onToggleAttrs}
          />
          <NodeChipMeta kp={gp.keyPoint} isWarning={isWarning} warningTooltip={warningTooltip} onOverride={onOverride} taxonomy={taxonomy} />
          {taxNode && <div className="kp-taxonomy-desc">{taxNode.description}</div>}
          {visibleAttrs && taxNode?.graph_attributes && <GraphAttrBlock attrs={taxNode.graph_attributes} />}
        </div>
      )}
    </>
  );
}

function PovPointCard({ gp, pov, config, selectedKeyPoint, overrides, taxonomy, visibleAttrs, onToggleAttrs, onOverride, onSelect, onContextMenu }: {
  gp: GroupedPoint; pov: string; config: PointConfig; selectedKeyPoint: SelectedPoint | null;
  overrides: Map<string, string>; taxonomy: Record<string, TaxonomyNode>; visibleAttrs: boolean;
  onToggleAttrs: () => void; onOverride: (key: string, nodeId: string) => void;
  onSelect: () => void; onContextMenu: (e: React.MouseEvent) => void;
}) {
  const meta = getPovPointMeta(gp, pov, overrides, taxonomy);
  return (
    <div className={`key-point-card${isPointSelected(selectedKeyPoint, gp.docId, pov, gp.index) ? ' selected' : ''}`} onClick={onSelect} onContextMenu={onContextMenu}>
      <PovTaxonomyDetails
        gp={gp} meta={meta} visibleAttrs={visibleAttrs} onToggleAttrs={onToggleAttrs}
        onOverride={(nodeId) => onOverride(meta.overrideKey, nodeId)} taxonomy={taxonomy}
      />
      <div className="kp-stance-row">
        <span className="kp-stance-label">Stance:</span>
        <span className={`kp-stance-value kp-stance--${gp.stance}`}>{STANCE_LABELS[gp.stance] || gp.stance}</span>
      </div>
      <div className="key-point-text">{gp.keyPoint.point}</div>
      <div className="key-point-meta">
        <span className="key-point-source">{gp.docTitle}</span>
        <span className="key-point-category" style={{ background: config.bgVar, color: config.colorVar }}>{gp.keyPoint.category}</span>
      </div>
    </div>
  );
}

function DocumentTaxonomyToggles({ taxNode, showDesc, showAttrs, onToggleDesc, onToggleAttrs }: {
  taxNode: TaxonomyNode; showDesc: boolean; showAttrs: boolean; onToggleDesc: () => void; onToggleAttrs: () => void;
}) {
  return (
    <>
      {taxNode.description && (
        <button className="kp-desc-toggle" onClick={(e) => { e.stopPropagation(); onToggleDesc(); }} title={showDesc ? 'Hide description' : 'Show description'}>
          {showDesc ? '▴' : '▾'} desc
        </button>
      )}
      {taxNode.graph_attributes && (
        <button className="kp-desc-toggle" onClick={(e) => { e.stopPropagation(); onToggleAttrs(); }} title={showAttrs ? 'Hide graph attributes' : 'Show graph attributes'}>
          {showAttrs ? '▴' : '▾'} attrs
        </button>
      )}
    </>
  );
}

function DocumentTaxonomyLabels({ taxNode, effectiveNodeId, hasCandidates, warningTooltip, showDesc, showAttrs, onToggleDesc, onToggleAttrs }: {
  taxNode: TaxonomyNode | null; effectiveNodeId: string | null | undefined; hasCandidates: boolean;
  warningTooltip: string; showDesc: boolean; showAttrs: boolean; onToggleDesc: () => void; onToggleAttrs: () => void;
}) {
  return (
    <>
      {!effectiveNodeId && hasCandidates && <span className="kp-unassigned-chip" title={warningTooltip}>Unassigned</span>}
      {taxNode && (
        <>
          <span className="kp-taxonomy-id">{taxNode.id}</span><span className="kp-taxonomy-label">{taxNode.label}</span>
          <DocumentTaxonomyToggles taxNode={taxNode} showDesc={showDesc} showAttrs={showAttrs} onToggleDesc={onToggleDesc} onToggleAttrs={onToggleAttrs} />
        </>
      )}
      {!taxNode && effectiveNodeId && (
        <><span className="kp-taxonomy-id">{effectiveNodeId}</span><span className="kp-taxonomy-label kp-taxonomy-unknown">Unknown node</span></>
      )}
    </>
  );
}

function DocumentTaxonomyDetails({ pt, meta, showDesc, showAttrs, onToggleDesc, onToggleAttrs, onOverride, taxonomy }: {
  pt: FragmentGroup['points'][number]; meta: ReturnType<typeof getPovPointMeta>; showDesc: boolean; showAttrs: boolean;
  onToggleDesc: () => void; onToggleAttrs: () => void; onOverride: (nodeId: string) => void; taxonomy: Record<string, TaxonomyNode>;
}) {
  const { effectiveNodeId, hasCandidates, taxNode, isWarning, warningTooltip } = meta;
  return (
    <>
      {(effectiveNodeId || hasCandidates) && (
        <div className={`kp-taxonomy${isWarning ? ' kp-chip-warning' : ''}`}>
          <DocumentTaxonomyLabels
            taxNode={taxNode} effectiveNodeId={effectiveNodeId} hasCandidates={hasCandidates}
            warningTooltip={warningTooltip} showDesc={showDesc} showAttrs={showAttrs}
            onToggleDesc={onToggleDesc} onToggleAttrs={onToggleAttrs}
          />
          <NodeChipMeta kp={pt.keyPoint} isWarning={isWarning} warningTooltip={warningTooltip} onOverride={onOverride} taxonomy={taxonomy} />
          {taxNode && showDesc && taxNode.description && <div className="kp-taxonomy-desc">{taxNode.description}</div>}
          {showAttrs && taxNode?.graph_attributes && <GraphAttrBlock attrs={taxNode.graph_attributes} />}
        </div>
      )}
    </>
  );
}

function DocumentPointCard({ pt, dg, selectedKeyPoint, overrides, taxonomy, visibleDescs, visibleAttrs, onToggleDesc, onToggleAttrs, onOverride, onSelect, onContextMenu }: {
  pt: FragmentGroup['points'][number]; dg: DocGroup; selectedKeyPoint: SelectedPoint | null;
  overrides: Map<string, string>; taxonomy: Record<string, TaxonomyNode>; visibleDescs: boolean; visibleAttrs: boolean;
  onToggleDesc: () => void; onToggleAttrs: () => void; onOverride: (key: string, nodeId: string) => void;
  onSelect: () => void; onContextMenu: (e: React.MouseEvent) => void;
}) {
  const config = POV_CONFIG[pt.pov];
  const meta = getPovPointMeta({
    docId: dg.docId, docTitle: dg.docTitle, index: pt.index, keyPoint: pt.keyPoint, stance: pt.stance, sortLabel: '',
  }, pt.pov, overrides, taxonomy);
  return (
    <div className={`key-point-card${isPointSelected(selectedKeyPoint, dg.docId, pt.pov, pt.index) ? ' selected' : ''}`} onClick={onSelect} onContextMenu={onContextMenu}>
      <div className="kp-pov-badge-row">
        <span className="kp-pov-badge" style={{ background: config?.bgVar, color: config?.colorVar }}>{config?.label || pt.pov}</span>
        <span className={`kp-stance-value kp-stance--${pt.stance}`}>{STANCE_LABELS[pt.stance] || pt.stance}</span>
        {meta.taxNode && <span className="kp-node-label" title={meta.taxNode.id}>{meta.taxNode.label}</span>}
      </div>
      <div className="key-point-text">{pt.keyPoint.point}</div>
      <DocumentTaxonomyDetails
        pt={pt} meta={meta} showDesc={visibleDescs} showAttrs={visibleAttrs}
        onToggleDesc={onToggleDesc} onToggleAttrs={onToggleAttrs}
        onOverride={(nodeId) => onOverride(meta.overrideKey, nodeId)} taxonomy={taxonomy}
      />
      <div className="key-point-meta">
        <span className="key-point-category" style={{ background: config?.bgVar, color: config?.colorVar }}>{pt.keyPoint.category}</span>
      </div>
    </div>
  );
}

function collectSummaryPoints(groups: Record<string, GroupedPoint[]>, sourceId: string, docTitle: string, summary: PipelineSummary, taxonomy: Record<string, TaxonomyNode>): void {
  if (!summary.pov_summaries) return;
  for (const [pov, povSummary] of Object.entries(summary.pov_summaries)) {
    if (!groups[pov]) continue;
    (povSummary.key_points ?? []).forEach((kp, idx) => {
      const taxNode = kp.taxonomy_node_id ? taxonomy[kp.taxonomy_node_id] : null;
      groups[pov].push({
        docId: sourceId, docTitle, index: idx, keyPoint: kp,
        stance: kp.stance || povSummary.stance || 'neutral',
        sortLabel: taxNode?.label || '\uffff',
      });
    });
  }
}

function collectSourceAggregate(groups: Record<string, GroupedPoint[]>, claims: AggregatedClaim[], unmapped: AggregatedUnmapped[], sourceId: string, summary: PipelineSummary | undefined, sources: Array<{ id: string; title?: string }>, taxonomy: Record<string, TaxonomyNode>): void {
  if (!summary) return;
  const source = sources.find(s => s.id === sourceId);
  const docTitle = source?.title || sourceId;
  collectSummaryPoints(groups, sourceId, docTitle, summary, taxonomy);
  if (summary.factual_claims) {
    for (const fc of summary.factual_claims) claims.push({ docId: sourceId, docTitle, ...fc });
  }
  if (summary.unmapped_concepts) {
    summary.unmapped_concepts.forEach((uc, idx) => {
      unmapped.push({ docId: sourceId, docTitle, sourceIndex: idx, ...uc });
    });
  }
}

function aggregateKeyPointData(selectedSourceIds: Set<string>, summaries: Record<string, PipelineSummary | undefined>, sources: Array<{ id: string; title?: string }>, taxonomy: Record<string, TaxonomyNode>, topic: ReturnType<typeof useTopic>) {
  const groups = emptyPovGroups<GroupedPoint>(topic);
  const claims: AggregatedClaim[] = [];
  const unmapped: AggregatedUnmapped[] = [];
  for (const sourceId of selectedSourceIds) {
    collectSourceAggregate(groups, claims, unmapped, sourceId, summaries[sourceId], sources, taxonomy);
  }
  for (const pov of Object.keys(groups)) groups[pov].sort((a, b) => a.sortLabel.localeCompare(b.sortLabel));
  return { groupedByPov: groups, factualClaims: claims, unmappedConcepts: unmapped };
}

function ViewModeToggle({ hasSelection, viewMode, onChange }: { hasSelection: boolean; viewMode: 'pov' | 'document'; onChange: (mode: 'pov' | 'document') => void }) {
  return (
    <>
      {hasSelection && (
        <div className="view-mode-toggle">
          <button className={`view-mode-btn${viewMode === 'pov' ? ' active' : ''}`} onClick={() => onChange('pov')}>POV</button>
          <button className={`view-mode-btn${viewMode === 'document' ? ' active' : ''}`} onClick={() => onChange('document')}>Document</button>
        </div>
      )}
    </>
  );
}

function ClaimsSection({ hasSelection, claims, expanded, onToggle, onSelect }: {
  hasSelection: boolean; claims: AggregatedClaim[]; expanded: boolean;
  onToggle: () => void; onSelect: (docId: string, claim: string) => void;
}) {
  return (
    <>
      {hasSelection && claims.length > 0 && (
        <div className="pov-accordion section-claims">
          <button className="pov-accordion-header section-header--claims" onClick={onToggle}>
            <span className="pov-accordion-arrow">{expanded ? '▼' : '▶'}</span>
            <span className="pov-accordion-label section-label--claims">Factual Claims</span>
            <span className="pov-accordion-count">{claims.length}</span>
          </button>
          {expanded && (
            <div className="pov-accordion-body">
              {claims.map((fc, i) => (
                <div key={`claim-${fc.docId}-${i}`} className="claim-card clickable" onClick={() => onSelect(fc.docId, fc.claim)}>
                  <div className="claim-text">{fc.claim}</div>
                  <div className="claim-meta">
                    <span className="claim-source">{fc.docTitle}</span>
                    <span className={`claim-position claim-position--${fc.doc_position}`}>{fc.doc_position}</span>
                    {fc.potential_conflict_id && <span className="claim-conflict">{fc.potential_conflict_id}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default function KeyPointsPane() {
  const topic = useTopic();
  const selectedSourceIds = useStore(s => s.selectedSourceIds);
  const summaries = useStore(s => s.summaries);
  const sources = useStore(s => s.sources);
  const taxonomy = useStore(s => s.taxonomy);
  const selectedKeyPoint = useStore(s => s.selectedKeyPoint);
  const selectKeyPoint = useStore(s => s.selectKeyPoint);
  const selectDocumentSearch = useStore(s => s.selectDocumentSearch);
  const [viewMode, setViewMode] = useState<'pov' | 'document'>(() => {
    const saved = localStorage.getItem('summaryviewer-view-mode');
    return saved === 'document' ? 'document' : 'pov';
  });
  const [expandedPovs, setExpandedPovs] = useState<Set<string>>(
    initialExpandedPovs(topic)
  );
  const [expandedDocs, setExpandedDocs] = useState<Set<string>>(new Set());
  const [expandedFragments, setExpandedFragments] = useState<Set<string>>(new Set());
  const [claimsExpanded, setClaimsExpanded] = useState(true);
  const [unmappedExpanded, setUnmappedExpanded] = useState(true);
  const [unmappedCollapsedPovs, setUnmappedCollapsedPovs] = useState<Set<string>>(new Set());
  const [visibleDescs, setVisibleDescs] = useState<Set<string>>(new Set());
  const [visibleAttrs, setVisibleAttrs] = useState<Set<string>>(new Set());
  const [overrides, setOverrides] = useState<Map<string, string>>(() => new Map());

  const handleOverride = useCallback((key: string, nodeId: string) => {
    setOverrides(prev => new Map(prev).set(key, nodeId));
  }, []);

  const toggleDesc = (key: string) => {
    setVisibleDescs(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAttrs = (key: string) => {
    setVisibleAttrs(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

  const handleCardContextMenu = useCallback((e: React.MouseEvent, taxonomyNodeId: string | null | undefined) => {
    if (!taxonomyNodeId) return;
    e.preventDefault();
    setCtxMenu({ x: e.clientX, y: e.clientY, nodeId: taxonomyNodeId });
  }, []);

  const handleEditInTaxonomyEditor = useCallback(async () => {
    if (ctxMenu) {
      const nodeId = ctxMenu.nodeId;
      setCtxMenu(null);
      const result = await window.electronAPI.openInTaxonomyEditor(nodeId);
      if (!result.ok) {
        alert(result.error || 'Could not open Taxonomy Editor.');
      }
    }
  }, [ctxMenu]);

  // Close context menu on click outside or Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [ctxMenu]);

  const handleViewModeChange = useCallback((mode: 'pov' | 'document') => {
    setViewMode(mode);
    localStorage.setItem('summaryviewer-view-mode', mode);
  }, []);

  const { groupedByPov, factualClaims, unmappedConcepts } = useMemo(
    () => aggregateKeyPointData(selectedSourceIds, summaries, sources, taxonomy, topic),
    [selectedSourceIds, summaries, sources, taxonomy, topic],
  );

  const docGroups = useMemo((): DocGroup[] => {
    const groups: DocGroup[] = [];

    for (const sourceId of selectedSourceIds) {
      const summary: PipelineSummary | undefined = summaries[sourceId];
      if (!summary?.pov_summaries) continue;

      const source = sources.find(s => s.id === sourceId);
      const docTitle = source?.title || sourceId;

      // Collect all key points for this doc, grouped by excerpt_context
      const fragmentMap = new Map<string, FragmentGroup['points']>();
      const fragmentOrder: string[] = [];

      for (const [pov, povSummary] of Object.entries(summary.pov_summaries)) {
        if (!POV_CONFIG[pov]) continue;
        (povSummary.key_points ?? []).forEach((kp, idx) => {
          const ctx = kp.excerpt_context || '(no context)';
          if (!fragmentMap.has(ctx)) {
            fragmentMap.set(ctx, []);
            fragmentOrder.push(ctx);
          }
          fragmentMap.get(ctx)!.push({
            pov,
            index: idx,
            keyPoint: kp,
            stance: kp.stance || povSummary.stance || 'neutral',
            taxNode: kp.taxonomy_node_id ? taxonomy[kp.taxonomy_node_id] || null : null,
          });
        });
      }

      if (fragmentOrder.length > 0) {
        groups.push({
          docId: sourceId,
          docTitle,
          fragments: fragmentOrder.map(ctx => ({
            excerptContext: ctx,
            points: fragmentMap.get(ctx)!,
          })),
        });
      }
    }

    return groups;
  }, [selectedSourceIds, summaries, sources, taxonomy]);

  // Auto-expand all docs and fragments when they first appear
  useEffect(() => {
    if (viewMode !== 'document') return;
    const newDocs = new Set(expandedDocs);
    const newFrags = new Set(expandedFragments);
    let changed = false;
    for (const dg of docGroups) {
      if (!newDocs.has(dg.docId)) {
        newDocs.add(dg.docId);
        changed = true;
      }
      for (const fg of dg.fragments) {
        const fragKey = `${dg.docId}::${fg.excerptContext}`;
        if (!newFrags.has(fragKey)) {
          newFrags.add(fragKey);
          changed = true;
        }
      }
    }
    if (changed) {
      setExpandedDocs(newDocs);
      setExpandedFragments(newFrags);
    }
  }, [docGroups, viewMode]);

  const toggleDoc = (docId: string) => {
    setExpandedDocs(prev => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  const toggleFragment = (fragKey: string) => {
    setExpandedFragments(prev => {
      const next = new Set(prev);
      if (next.has(fragKey)) next.delete(fragKey);
      else next.add(fragKey);
      return next;
    });
  };

  const togglePov = (pov: string) => {
    setExpandedPovs(prev => {
      const next = new Set(prev);
      if (next.has(pov)) {
        next.delete(pov);
      } else {
        next.add(pov);
      }
      return next;
    });
  };

  const totalPoints = Object.values(groupedByPov).reduce((sum, arr) => sum + arr.length, 0);

  const hasSelection = selectedSourceIds.size > 0;

  return (
    <>
      <div className="pane-header">
        <h2>Key Points</h2>
        <div className="pane-header-right">
          <ViewModeToggle hasSelection={hasSelection} viewMode={viewMode} onChange={handleViewModeChange} />
          <span className="point-count">{totalPoints} points</span>
        </div>
      </div>
      <div className="pane-body">
        {!hasSelection && (
          <div className="empty-state">
            Select one or more sources to see key points
          </div>
        )}

        {/* === POV View === */}
        {viewMode === 'pov' && Object.entries(POV_CONFIG).map(([pov, config]) => {
          const points = groupedByPov[pov] || [];
          if (!hasSelection || points.length === 0) return null;

          const isExpanded = expandedPovs.has(pov);

          return (
            <div key={pov} className="pov-accordion">
              <button
                className="pov-accordion-header"
                style={{ borderLeftColor: config.colorVar }}
                onClick={() => togglePov(pov)}
              >
                <span className="pov-accordion-arrow">{isExpanded ? '\u25BC' : '\u25B6'}</span>
                <span className="pov-accordion-label" style={{ color: config.colorVar }}>
                  {config.label}
                </span>
                <span className="pov-accordion-count">{points.length}</span>
              </button>

              {isExpanded && (
                <div className="pov-accordion-body">
                  {points.map((gp) => {
                    const attrKey = `pov-${gp.docId}-${pov}-${gp.index}`;
                    return (
                      <PovPointCard
                        key={`${gp.docId}-${pov}-${gp.index}`}
                        gp={gp} pov={pov} config={config} selectedKeyPoint={selectedKeyPoint}
                        overrides={overrides} taxonomy={taxonomy} visibleAttrs={visibleAttrs.has(attrKey)}
                        onToggleAttrs={() => toggleAttrs(attrKey)} onOverride={handleOverride}
                        onSelect={() => selectKeyPoint(gp.docId, pov, gp.index)}
                        onContextMenu={(e) => handleCardContextMenu(e, gp.keyPoint.taxonomy_node_id)}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {/* === Document View === */}
        {viewMode === 'document' && hasSelection && docGroups.map((dg) => {
          const isDocExpanded = expandedDocs.has(dg.docId);
          const totalFragPoints = dg.fragments.reduce((s, f) => s + f.points.length, 0);

          return (
            <div key={dg.docId} className="pov-accordion doc-accordion">
              <button
                className="pov-accordion-header doc-accordion-header"
                onClick={() => toggleDoc(dg.docId)}
              >
                <span className="pov-accordion-arrow">{isDocExpanded ? '\u25BC' : '\u25B6'}</span>
                <span className="pov-accordion-label doc-accordion-label">{dg.docTitle}</span>
                <span className="pov-accordion-count">{totalFragPoints} pts / {dg.fragments.length} fragments</span>
              </button>

              {isDocExpanded && (
                <div className="pov-accordion-body">
                  {dg.fragments.map((fg) => {
                    const fragKey = `${dg.docId}::${fg.excerptContext}`;
                    const isFragExpanded = expandedFragments.has(fragKey);

                    return (
                      <div key={fragKey} className="fragment-accordion">
                        <button
                          className="fragment-accordion-header"
                          onClick={() => toggleFragment(fragKey)}
                        >
                          <span className="pov-accordion-arrow">{isFragExpanded ? '\u25BC' : '\u25B6'}</span>
                          <span className="fragment-accordion-label">{fg.excerptContext}</span>
                          <span className="pov-accordion-count">{fg.points.length}</span>
                        </button>

                        {isFragExpanded && (
                          <div className="fragment-accordion-body">
                            {fg.points.map((pt) => {
                              const descKey = `${dg.docId}-${pt.pov}-${pt.index}`;
                              const attrKey = `doc-${dg.docId}-${pt.pov}-${pt.index}`;
                              return (
                                <DocumentPointCard
                                  key={`${dg.docId}-${pt.pov}-${pt.index}`}
                                  pt={pt} dg={dg} selectedKeyPoint={selectedKeyPoint}
                                  overrides={overrides} taxonomy={taxonomy}
                                  visibleDescs={visibleDescs.has(descKey)} visibleAttrs={visibleAttrs.has(attrKey)}
                                  onToggleDesc={() => toggleDesc(descKey)} onToggleAttrs={() => toggleAttrs(attrKey)}
                                  onOverride={handleOverride}
                                  onSelect={() => selectKeyPoint(dg.docId, pt.pov, pt.index)}
                                  onContextMenu={(e) => handleCardContextMenu(e, pt.keyPoint.taxonomy_node_id)}
                                />
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {/* === Factual Claims === */}
        <ClaimsSection
          hasSelection={hasSelection} claims={factualClaims} expanded={claimsExpanded}
          onToggle={() => setClaimsExpanded(v => !v)} onSelect={selectDocumentSearch}
        />

        {/* === Unmapped Concepts === */}
        {hasSelection && unmappedConcepts.length > 0 && (() => {
          // Group by POV, sort each group by label
          const POV_ORDER = unmappedPovOrder(topic);
          const byPov = new Map<string, AggregatedUnmapped[]>();
          for (const pov of POV_ORDER) byPov.set(pov, []);
          for (const uc of unmappedConcepts) {
            const key = uc.suggested_pov || 'situations';
            if (!byPov.has(key)) byPov.set(key, []);
            byPov.get(key)!.push(uc);
          }
          for (const group of byPov.values()) {
            group.sort((a, b) => (a.suggested_label || a.concept || '').localeCompare(b.suggested_label || b.concept || ''));
          }
          const resolved = unmappedConcepts.filter(uc => uc.resolved_node_id).length;
          const countLabel = resolved > 0
            ? `${unmappedConcepts.length - resolved} open / ${unmappedConcepts.length}`
            : String(unmappedConcepts.length);

          return (
            <div className="pov-accordion section-unmapped">
              <button
                className="pov-accordion-header section-header--unmapped"
                onClick={() => setUnmappedExpanded(v => !v)}
              >
                <span className="pov-accordion-arrow">{unmappedExpanded ? '\u25BC' : '\u25B6'}</span>
                <span className="pov-accordion-label section-label--unmapped">Unmapped Concepts</span>
                <span className="pov-accordion-count">{countLabel}</span>
              </button>

              {unmappedExpanded && (
                <div className="pov-accordion-body">
                  {POV_ORDER.map(pov => {
                    const group = byPov.get(pov) || [];
                    if (group.length === 0) return null;
                    const cfg = POV_CONFIG[pov];
                    const povLabel = cfg?.label || pov;
                    const povColor = cfg?.colorVar || 'var(--text-secondary)';
                    const isPovCollapsed = unmappedCollapsedPovs.has(pov);
                    const togglePov = () => {
                      setUnmappedCollapsedPovs(prev => {
                        const next = new Set(prev);
                        if (next.has(pov)) next.delete(pov);
                        else next.add(pov);
                        return next;
                      });
                    };
                    return (
                      <div key={pov} className="unmapped-pov-group">
                        <button className="unmapped-pov-header" style={{ color: povColor }} onClick={togglePov}>
                          <span className="unmapped-pov-arrow">{isPovCollapsed ? '\u25B6' : '\u25BC'}</span>
                          {povLabel} <span className="unmapped-pov-count">({group.length})</span>
                        </button>
                        {!isPovCollapsed && group.map((uc, i) => (
                          <UnmappedCard
                            key={`unmapped-${uc.docId}-${uc.sourceIndex}`}
                            uc={uc}
                            index={i}
                            onSelect={() => selectDocumentSearch(uc.docId, uc.concept)}
                          />
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="kp-context-menu"
          style={{ top: ctxMenu.y, left: ctxMenu.x }}
        >
          <button className="kp-context-menu-item" onClick={handleEditInTaxonomyEditor}>
            Edit in Taxonomy Editor
          </button>
        </div>
      )}
    </>
  );
}
