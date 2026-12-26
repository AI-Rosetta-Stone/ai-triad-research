// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { TaxonomyRef, TranscriptEntry } from '../../types/debate';
import type { CoverageMap, StrengthWeightedCoverage } from '@lib/debate/coverageTracker';
import { humanizeSpeakerIds } from '../../utils/humanizeSpeakers';
import { useTopicSeats } from '../../topic/seats';
import {
  nodeIdToTab, getNodeLabel,
  buildExplainPrompt, buildSelectionExplainPrompt, fixMarkdownLinks, resolvePolRef, getPolicyAction,
} from './utils';
import type { PolicyRefEntry } from './utils';
import { NodePopupButton } from './NodePopupButton';
import { AttackStatusPill } from './AttackStatusPill';
import { TheoryLink } from '../shared/TheoryLink';
import { SectionErrorBoundary } from './SectionErrorBoundary';
import { normalizeAnticipatedItem, parseLenses, parseWorkProduct, stripLeadingVerb, type ParsedAssumption, type ParsedAttack, type ParsedClaim, type ParsedLens, type SteelmanContext, type WarnFn } from './claimMap';
import { ExplainPanel } from './ExplainPanel';
import { EvidenceLink, EvidenceSlot, useEvidenceDisclosure } from './StatementEvidence';
import { registerExplainTarget } from './explainRequestBus';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTopic } from '../../topic/TopicProvider';
import { taxonomyLoadedFor } from './collapsedSummary';
import { WhyNodePopover } from './WhyNodePopover';
import { GlossaryText } from './glossary/glossarySlice';
import { SourceRowMark } from '../sourceMark/SourceMark';
import './TaxonomyRefs.css';

export function CoverageBadge({ coverageMap, strengthWeighted }: { coverageMap: CoverageMap; strengthWeighted?: StrengthWeightedCoverage | null }) {
  const { stats } = coverageMap;
  const pct = Math.round(stats.coveragePercentage);
  const colorClass = pct > 75 ? 'coverage-badge-green' : pct >= 40 ? 'coverage-badge-yellow' : 'coverage-badge-red';
  const covered = stats.coveredCount + stats.partiallyCoveredCount;
  const swPct = strengthWeighted ? Math.round(strengthWeighted.strength_weighted_coverage) : null;
  const titleParts = [
    `TAXONOMY GROUNDING`,
    `Measures how many of this debate's claims are grounded in taxonomy nodes.`,
    ``,
    `Current: ${covered}/${stats.totalClaims} claims grounded (${pct}%)`,
    `  ${stats.coveredCount} fully grounded (claim maps to 1+ taxonomy nodes)`,
    `  ${stats.partiallyCoveredCount} partially grounded (weak or indirect mapping)`,
    `  ${stats.uncoveredCount} ungrounded (no taxonomy connection)`,
  ];
  if (swPct !== null) {
    titleParts.push(``);
    titleParts.push(`Strength-weighted: ${swPct}%`);
    titleParts.push(`Weights each claim by its QBAF argumentation strength,`);
    titleParts.push(`so strongly-supported claims count more than weak ones.`);
  }
  titleParts.push(``);
  titleParts.push(`Color bands: green >75% | yellow 40-75% | red <40%`);
  titleParts.push(`Higher grounding = debate is well-anchored in the taxonomy.`);

  return (
    <span className={`coverage-badge ${colorClass}`} title={titleParts.join('\n')}>
      Grounding: {covered}/{stats.totalClaims} ({pct}%){swPct !== null && swPct !== pct ? ` · str: ${swPct}%` : ''}
    </span>
  );
}

function CaveatsBox({ caveats }: { caveats: string[] }) {
  const qualityCaveats = caveats.filter(c => !c.startsWith('[Ungrounded]'));
  const ungroundedCaveats = caveats.filter(c => c.startsWith('[Ungrounded]'));
  return (
    <div className="taxrefs-caveats-box">
      {qualityCaveats.length > 0 && (
        <>
          <div className="taxrefs-caveat-heading-amber">
            Argument Caveats — limitations a critical reader would challenge:
          </div>
          <ul className="taxrefs-caveat-list">
            {qualityCaveats.map((c, i) => (
              <li key={i} className="taxrefs-caveat-li">{humanizeSpeakerIds(c)}</li>
            ))}
          </ul>
        </>
      )}
      {ungroundedCaveats.length > 0 && (
        <>
          <div className="taxrefs-caveat-heading-indigo">
            Ungrounded Claims — from model knowledge, not the source corpus:
          </div>
          <ul className="taxrefs-caveat-list-last">
            {ungroundedCaveats.map((c, i) => (
              <li key={i} className="taxrefs-caveat-li-indigo">
                {humanizeSpeakerIds(c.replace('[Ungrounded] ', ''))}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function RefsHeader({ entry, explainOpen, onExplain, onToggleCaveats, evidenceOpen, onToggleEvidence }: {
  entry?: TranscriptEntry;
  explainOpen: boolean;
  onExplain: () => void;
  onToggleCaveats: () => void;
  evidenceOpen: boolean;
  onToggleEvidence: () => void;
}) {
  return (
    <div className="debate-taxonomy-refs">
      {entry && <EvidenceLink entryId={entry.id} open={evidenceOpen} onToggle={onToggleEvidence} />}
      {entry && entry.speaker !== 'system' && entry.type !== 'fact-check' && (
        <button
          className="debate-reasoning-toggle"
          onClick={onExplain}
          aria-expanded={explainOpen}
          title="Explain this exchange in-app"
        >
          Explain
        </button>
      )}
      {entry?.caveats && entry.caveats.length > 0 && (
        <>
          <button
            className="debate-reasoning-toggle taxrefs-caveats-btn"
            onClick={onToggleCaveats}
            title="Unresolved argument limitations identified by the judge"
          >
            Caveats ({entry.caveats.length})
          </button>
          {/* Doc link beside the Caveats control, gated on has-caveats (t/2418). An engineering doc, so the label says so (t/2153, TL ruling). */}
          <TheoryLink
            docPath="docs/citation-diagnostics-design.md"
            text="Citation diagnostics design (technical)"
            compact
            className="taxrefs-refs-help"
          />
        </>
      )}
    </div>
  );
}

function BriefSection({ briefStage }: { briefStage: { work_product: Record<string, unknown> } }) {
  return (
    <details open className="debate-reasoning-section">
      <summary className="debate-reasoning-section-title taxrefs-section-brief">BRIEF</summary>
      <div className="debate-reasoning-section-body">
        {/* t/2153 pattern B: the doc link is the first line of the body, never inside the summary (which would toggle it) */}
        <div className="taxrefs-section-doc"><TheoryLink docPath="docs/artifact-guide.md" text="Artifact guide" compact /></div>
        {(briefStage.work_product as Record<string, unknown>).situation_assessment
          ? <p className="taxrefs-brief-text">{String((briefStage.work_product as Record<string, unknown>).situation_assessment)}</p>
          : <p className="taxrefs-brief-empty">No situation assessment captured.</p>}
      </div>
    </details>
  );
}

function DirectiveBox({ wp }: { wp: Record<string, unknown> }) {
  const drp = wp.directive_response_plan as string | undefined;
  const dr = wp.directive_response as { directive: string; how_addressed: string } | undefined;
  if (!drp && !dr) return null;
  return (
    <div className="taxrefs-directive-box">
      <span className="taxrefs-directive-badge">MODERATOR DIRECTIVE</span>
      {dr && (
        <>
          <div className="taxrefs-mt-4"><strong>Directive:</strong> {dr.directive}</div>
          <div><strong>How addressed:</strong> {dr.how_addressed}</div>
        </>
      )}
      {drp && !dr && <div className="taxrefs-mt-4">{String(drp)}</div>}
    </div>
  );
}

function StrategicGoalBox({ wp }: { wp: Record<string, unknown> }) {
  if (!wp.strategic_goal) return null;
  return (
    <div className="taxrefs-goal-box">
      {String(wp.strategic_goal)}
    </div>
  );
}

function CoreThesisBox({ wp }: { wp: Record<string, unknown> }) {
  if (!wp.core_thesis) return null;
  return (
    <div className="taxrefs-thesis-box">
      <span className="taxrefs-inline-label">Core Thesis: </span>
      {String(wp.core_thesis)}
    </div>
  );
}

function FramingBox({ wp }: { wp: Record<string, unknown> }) {
  if (!wp.framing_choices) return null;
  return (
    <div className="taxrefs-framing-box">
      <span className="taxrefs-inline-label">Framing: </span>
      {Array.isArray(wp.framing_choices)
        ? (wp.framing_choices as { frame: string; why: string }[]).map((fc, i) => (
          <div key={i} className={i > 0 ? 'taxrefs-mt-4' : 'taxrefs-mt-2'}>
            <strong>{fc.frame}</strong>
            {fc.why && <span className="taxrefs-framing-why"> — {fc.why}</span>}
          </div>
        ))
        : <span>{String(wp.framing_choices)}</span>
      }
    </div>
  );
}

function PlannedMovesBox({ wp }: { wp: Record<string, unknown> }) {
  if (!Array.isArray(wp.planned_moves) || (wp.planned_moves as unknown[]).length === 0) return null;
  return (
    <details open className="taxrefs-details"><summary className="taxrefs-summary">Planned Moves</summary>
      {(wp.planned_moves as { move: string; target?: string; detail: string }[]).map((m, i) => (
        <div key={i} className="taxrefs-move-item">
          <span className="taxrefs-move-badge">{m.move}</span>
          {m.target && <span className="taxrefs-move-target">{'→'} {m.target}</span>}
          {m.detail && <div className="taxrefs-detail-2xs">{m.detail}</div>}
        </div>
      ))}
    </details>
  );
}

function ArgumentStructureBox({ wp }: {
  wp: Record<string, unknown>;
}) {
  if (!Array.isArray(wp.argument_structure) || (wp.argument_structure as unknown[]).length === 0) return null;
  return (
    <details open className="taxrefs-details"><summary className="taxrefs-summary">Argumentation Structure</summary>
      {(wp.argument_structure as { point: string; evidence: string; taxonomy_anchor: string }[]).map((s, i) => (
        <div key={i} className="taxrefs-arg-item">
          <div className="taxrefs-arg-point">{s.point}</div>
          {s.evidence && <div className="taxrefs-detail-2xs">{s.evidence}</div>}
          {s.taxonomy_anchor && (
            <div className="taxrefs-mt-2">
              <span className="taxrefs-anchor-label">Anchor: </span>
              <NodePopupButton nodeId={s.taxonomy_anchor} className="taxrefs-anchor-btn" />
            </div>
          )}
        </div>
      ))}
    </details>
  );
}

function ArgumentSketchBox({ wp }: { wp: Record<string, unknown> }) {
  if (!wp.argument_sketch) return null;
  return (
    <details open className="taxrefs-details"><summary className="taxrefs-summary">Argument Sketch</summary>
      <div className="taxrefs-sketch-box">
        {String(wp.argument_sketch)}
      </div>
    </details>
  );
}

function AnticipatedBox({ wp, field, title }: { wp: Record<string, unknown>; field: string; title: string }) {
  const items = wp[field];
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <details className="taxrefs-details"><summary className="taxrefs-summary">{title}</summary>
      <ul className="taxrefs-anticipated-list">
        {items.map((r, i) => (
          <li key={i}>{normalizeAnticipatedItem(r)}</li>
        ))}
      </ul>
    </details>
  );
}

interface ClaimMapLayoutProps {
  wp: Record<string, unknown>;
  stage?: string;
  camp?: string; // the speaker's camp, e.g. SKEPTIC
  motion?: string; // the session motion; the line is omitted when absent
  steelmanCtx?: SteelmanContext; // the debate's steelman nodes, for tagged attacks (t/388)
}

/** t/388: a linked steelman shows its own text and verdict on the attack card. Without one the
 *  attack reads as Unverified and shows its own challenge text. */
function attackText(attack: ParsedAttack): string {
  return attack.steelman ? attack.steelman.text : attack.text;
}

function attackStatus(attack: ParsedAttack): string {
  const verdict = attack.steelman?.verdict;
  if (verdict === 'faithful') return 'Faithful to target';
  if (verdict === 'diverges') return 'Misrepresents target';
  return 'Unverified';
}

/** The verdict pill, plus the steelman's node id once the tag has resolved to a real node (Design p/14#91).
 *  A tag that resolves to nothing shows no id (TL p/11#53). */
function AttackFooter({ attack }: { attack: ParsedAttack }) {
  return (
    <div className="claim-map-attack-footer">
      <AttackStatusPill status={attackStatus(attack)} />
      {attack.steelman && attack.steelmanId && <span className="claim-map-attack-id">{attack.steelmanId}</span>}
    </div>
  );
}

function attackEyebrowSuffix(attack: ParsedAttack): string {
  return attack.steelman ? ` · STEELMAN OF THE ${attack.steelman.camp.toUpperCase()}` : '';
}

// Every item the claim map skips is logged, so the fallback is never silent.
const warnClaimMap: WarnFn = message => getGlobalRecorder()?.record({
  type: 'system.error',
  component: 'debate-workspace',
  level: 'warn',
  message: `Claim map: ${message}`,
});

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function ClaimMapHeader({ eyebrow, counts, coreThesis, strategicGoal, motion }: {
  eyebrow: string;
  counts: string;
  coreThesis: string;
  strategicGoal: string;
  motion?: string;
}) {
  return (
    <header className="claim-map-header">
      <div className="claim-map-header-top">
        <div className="claim-map-eyebrow">{eyebrow}</div>
        <div className="claim-map-counts">{counts}</div>
      </div>
      {coreThesis && <h2 className="claim-map-headline">{coreThesis}</h2>}
      {strategicGoal && (
        <div className="claim-map-ask">
          <strong>The ask:</strong> {stripLeadingVerb(strategicGoal)}
        </div>
      )}
      {motion && <div className="claim-map-motion">Motion — {motion}</div>}
    </header>
  );
}

function ClaimMapLenses({ lenses }: { lenses: ParsedLens[] }) {
  return (
    <ul className="claim-map-lenses">
      {lenses.map((lens, i) => (
        <li key={i} className="claim-map-lens-card">
          <div className="claim-map-lens-eyebrow">LENS {i + 1}</div>
          <h3 className="claim-map-lens-title">{lens.title}</h3>
          {lens.why && <p className="claim-map-lens-why">{lens.why}</p>}
        </li>
      ))}
    </ul>
  );
}

function ClaimMapRow({ claim }: {
  claim: ParsedClaim;
}) {
  const anchor = claim.taxonomy_anchor;
  return (
    <li className="claim-map-row">
      <div className="claim-map-claim-col">
        <div className="claim-map-claim-card">
          <div className="claim-map-claim-badge">C{claim.index}</div>
          <p className="claim-map-claim-point">{claim.point}</p>
          {claim.evidence && <div className="claim-map-claim-evidence"><strong>Evidence</strong> · {claim.evidence}</div>}
          {anchor && (
            <NodePopupButton nodeId={anchor} className="claim-map-anchor-chip" />
          )}
        </div>
      </div>
      <div className="claim-map-attack-col" role="group" aria-label={claim.attack ? `Attack on C${claim.index}` : `No attack mapped to C${claim.index}`}>
        {claim.attack ? (
          <div className="claim-map-attack-card">
            <div className="claim-map-attack-eyebrow">← ATTACK ON C{claim.index}{attackEyebrowSuffix(claim.attack)}</div>
            <p className="claim-map-attack-text">{attackText(claim.attack)}</p>
            <AttackFooter attack={claim.attack} />
          </div>
        ) : (
          <div className="claim-map-no-attack">
            <p className="claim-map-no-attack-title">No attack mapped</p>
            <p className="claim-map-no-attack-text">No anticipated attack targets this claim.</p>
          </div>
        )}
      </div>
    </li>
  );
}

function ClaimMapArgument({ claims, unmappedAttacks }: {
  claims: ParsedClaim[];
  unmappedAttacks: ParsedAttack[];
}) {
  return (
    <div className="claim-map-section">
      <div className="claim-map-arg-header">
        <h3>Argument</h3>
        <div className="claim-map-legend">
          <span className="claim-map-legend-item">
            <span className="claim-map-dot claim-map-dot-info">●</span> Our claim
          </span>
          <span className="claim-map-legend-item">
            <span className="claim-map-dot claim-map-dot-warning">●</span> Anticipated attack
          </span>
        </div>
      </div>
      <ol className="claim-map-grid" aria-label="Argument: claims and anticipated attacks">
        {claims.map(claim => (
          <ClaimMapRow key={claim.index} claim={claim} />
        ))}
      </ol>
      {unmappedAttacks.length > 0 && (
        <div className="claim-map-unmapped-attacks">
          {unmappedAttacks.map((attack, i) => (
            <div key={i} className="claim-map-unmapped-row">
              <div className="claim-map-unmapped-label">Unmapped attack</div>
              <div className="claim-map-attack-card">
                {/* t/388: an unmapped attack names no claim, so its eyebrow is only the steelman label. Without it the steelman's text would read as the attack. */}
                {attack.steelman && <div className="claim-map-attack-eyebrow">STEELMAN OF THE {attack.steelman.camp.toUpperCase()}</div>}
                <p className="claim-map-attack-text">{attackText(attack)}</p>
                <AttackFooter attack={attack} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ClaimMapAssumptions({ assumptions }: { assumptions: ParsedAssumption[] }) {
  return (
    <div className="claim-map-assumptions">
      {assumptions.map((assumption, i) => (
        <div key={i} className="claim-map-assumption-card">
          <div className="claim-map-assumption-eyebrow">
            {assumption.tagged ? 'LOAD-BEARING ASSUMPTION · UNDERPINS THE ASK' : 'ANTICIPATED CHALLENGE'}
          </div>
          <p className="claim-map-assumption-text">{assumption.text}</p>
        </div>
      ))}
    </div>
  );
}

function ClaimMapMore({ wp }: { wp: Record<string, unknown> }) {
  // Hidden when the entry has none of the three sections, so no empty disclosure shows.
  if (!wp.planned_moves && !wp.argument_sketch && !wp.anticipated_responses) return null;
  return (
    <details className="claim-map-more">
      {/* The caret is drawn in CSS from the [open] state. */}
      <summary className="claim-map-more-summary">
        <span className="claim-map-more-toggle" aria-hidden="true" /> More from the plan
      </summary>
      <div className="claim-map-more-content">
        <SectionErrorBoundary section="Planned Moves"><PlannedMovesBox wp={wp} /></SectionErrorBoundary>
        <SectionErrorBoundary section="Argument Sketch"><ArgumentSketchBox wp={wp} /></SectionErrorBoundary>
        <SectionErrorBoundary section="Anticipated Responses">
          <AnticipatedBox wp={wp} field="anticipated_responses" title="Anticipated Responses" />
        </SectionErrorBoundary>
      </div>
    </details>
  );
}

// Legacy entries (no core_thesis or strategic_goal) keep the old stacked view.
function LegacyPlanView({ wp }: {
  wp: Record<string, unknown>;
}) {
  return (
    <>
      <SectionErrorBoundary section="Strategic Goal"><StrategicGoalBox wp={wp} /></SectionErrorBoundary>
      <SectionErrorBoundary section="Framing"><FramingBox wp={wp} /></SectionErrorBoundary>
      <SectionErrorBoundary section="Planned Moves"><PlannedMovesBox wp={wp} /></SectionErrorBoundary>
      <SectionErrorBoundary section="Argument Structure">
        <ArgumentStructureBox wp={wp} />
      </SectionErrorBoundary>
      <SectionErrorBoundary section="Argument Sketch"><ArgumentSketchBox wp={wp} /></SectionErrorBoundary>
      <SectionErrorBoundary section="Anticipated Responses">
        <AnticipatedBox wp={wp} field="anticipated_responses" title="Anticipated Responses" />
      </SectionErrorBoundary>
      <SectionErrorBoundary section="Anticipated Challenges">
        <AnticipatedBox wp={wp} field="anticipated_challenges" title="Anticipated Challenges" />
      </SectionErrorBoundary>
    </>
  );
}

// Zero terms are left out. No "verified" term until verification is wired (t/388).
// Zero terms are left out, verified included: only a steelman with a verdict counts (t/388).
function claimMapCounts(claimCount: number, attackCount: number, assumptionCount: number, verifiedCount: number): string {
  return [
    claimCount > 0 && plural(claimCount, 'claim'),
    attackCount > 0 && plural(attackCount, 'attack'),
    assumptionCount > 0 && plural(assumptionCount, 'assumption'),
    verifiedCount > 0 && `${verifiedCount} verified`,
  ].filter(Boolean).join(' · ');
}

function ClaimMapLayout({ wp, stage = '', camp, motion, steelmanCtx }: ClaimMapLayoutProps) {
  const { claims, unmappedAttacks, assumptions, verifiedAttacks } = useMemo(() => parseWorkProduct(wp, warnClaimMap, steelmanCtx), [wp, steelmanCtx]);

  const coreThesis = wp.core_thesis ? String(wp.core_thesis) : '';
  const strategicGoal = wp.strategic_goal ? String(wp.strategic_goal) : '';
  const lenses = useMemo(() => parseLenses(wp.framing_choices, warnClaimMap), [wp]);

  if (!coreThesis && !strategicGoal) {
    return <LegacyPlanView wp={wp} />;
  }

  const totalAttacks = claims.filter(c => c.attack).length + unmappedAttacks.length;
  const counts = claimMapCounts(claims.length, totalAttacks, assumptions.length, verifiedAttacks);

  return (
    <div className="claim-map-layout">
      <SectionErrorBoundary section="Plan Header">
        <ClaimMapHeader
          eyebrow={[camp, stage || 'plan'].filter(Boolean).map(part => String(part).toUpperCase()).join(' · ')}
          counts={counts}
          coreThesis={coreThesis}
          strategicGoal={strategicGoal}
          motion={motion}
        />
      </SectionErrorBoundary>
      {lenses.length > 0 && (
        <SectionErrorBoundary section="Lenses"><ClaimMapLenses lenses={lenses} /></SectionErrorBoundary>
      )}
      {claims.length > 0 && (
        <SectionErrorBoundary section="Argument">
          <ClaimMapArgument
            claims={claims}
            unmappedAttacks={unmappedAttacks}
          />
        </SectionErrorBoundary>
      )}
      {assumptions.length > 0 && (
        <SectionErrorBoundary section="Assumptions"><ClaimMapAssumptions assumptions={assumptions} /></SectionErrorBoundary>
      )}
      <SectionErrorBoundary section="More from the plan"><ClaimMapMore wp={wp} /></SectionErrorBoundary>
    </div>
  );
}

/** t/388: the session motion, but only when this entry belongs to the active debate. A chat answer
 *  or an entry from another debate gets no motion line rather than someone else's topic. */
function motionForEntry(debate: { topic?: { final?: string }; transcript?: { id: string }[] } | null | undefined, entryId: string | undefined): string | undefined {
  if (!debate || !entryId || !debate.transcript?.some(t => t.id === entryId)) return undefined;
  return debate.topic?.final || undefined;
}

function PlanBody({ planStage, entry }: {
  entry?: TranscriptEntry;
  planStage: { stage: string; raw_response: string; work_product: Record<string, unknown> };
}) {
  const motion = useDebateStore(s => motionForEntry(s.activeDebate, entry?.id));
  // t/388: the debate's argument-network nodes, so a tagged attack can resolve its steelman.
  const networkNodes = useDebateStore(s => s.activeDebate?.argument_network?.nodes);
  const topic = useTopic();
  const steelmanCtx = useMemo<SteelmanContext>(
    () => ({ topic, nodes: networkNodes ?? [], entryId: entry?.id, speaker: entry?.speaker ?? '' }),
    [topic, networkNodes, entry?.id, entry?.speaker],
  );
  const wp = planStage.work_product as Record<string, unknown>;
  if (!wp || Object.keys(wp).length === 0) {
    return <Markdown remarkPlugins={[remarkGfm]}>{fixMarkdownLinks(planStage.raw_response)}</Markdown>;
  }
  
  // t/331: claim-map layout. Entries with no thesis or goal use the legacy view inside it.
  return (
    <>
      <SectionErrorBoundary section="Directive"><DirectiveBox wp={wp} /></SectionErrorBoundary>
      <SectionErrorBoundary section="Claim Map Layout">
        <ClaimMapLayout
          wp={wp}
          // t/388: the stage word comes from the entry type; the entry has no round number to show.
          stage={entry?.type === 'opening' ? 'opening plan' : planStage.stage}
          camp={entry?.speaker}
          motion={motion}
          steelmanCtx={steelmanCtx}
        />
      </SectionErrorBoundary>
    </>
  );
}

function PlanSection({ planStage, entry }: {
  entry?: TranscriptEntry;
  planStage: { stage: string; raw_response: string; work_product: Record<string, unknown> };
}) {
  return (
    <details open className="debate-reasoning-section">
      <summary className="debate-reasoning-section-title taxrefs-section-plan">PLAN</summary>
      <div className="debate-reasoning-section-body">
        <div className="taxrefs-section-doc"><TheoryLink docPath="docs/artifact-guide.md" text="Artifact guide" compact /></div>
        <PlanBody planStage={planStage} entry={entry} />
      </div>
    </details>
  );
}

/** t/187: BDI groups in Taxonomy-tree order. Situation nodes (`sit-NNN`) carry no BDI
 *  category; they get their own group after Beliefs rather than being dropped. */
const BDI_GROUPS = [
  { key: 'desires', label: 'Desires' },
  { key: 'intentions', label: 'Intentions' },
  { key: 'beliefs', label: 'Beliefs' },
  { key: 'situations', label: 'Situations' },
] as const;

/** Category from a `{pov}-{category}-NNN` node id, or `situations` for `sit-NNN` and legacy `cc-NNN`. An id matching
 *  neither is shown under Situations so it stays visible, with a WARN (Design, p/14#20). */
function bdiGroupKey(nodeId: string): string {
  const [prefix, cat] = nodeId.split('-');
  if (cat === 'desires' || cat === 'intentions' || cat === 'beliefs') return cat;
  if (prefix === 'sit' || prefix === 'cc') return 'situations';
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'debate-workspace',
    level: 'warn',
    message: `BDI grounding: node id "${nodeId}" has no BDI category and isn't a situation; showing it under Situations`,
  });
  return 'situations';
}

/** Non-empty BDI groups in BDI_GROUPS order, each sorted by relevance (desc). */
function groupRefsByBdi(refs: TaxonomyRef[]): { key: string; label: string; refs: TaxonomyRef[] }[] {
  const sorted = [...refs].sort((a, b) => (b.relevance_score ?? 0) - (a.relevance_score ?? 0));
  const keyed = sorted.map(r => ({ ref: r, key: bdiGroupKey(r.node_id) }));
  return BDI_GROUPS
    .map(g => ({ key: g.key, label: g.label, refs: keyed.filter(k => k.key === g.key).map(k => k.ref) }))
    .filter(g => g.refs.length > 0);
}

/** t/2157: a statement's taxonomy nodes in the order its own Why tab lists them (BDI groups, then Situations), for the collapsed card's one-line Why summary. */
export function orderedNodeRefs(refs: TaxonomyRef[]): TaxonomyRef[] {
  return groupRefsByBdi(refs).flatMap(g => g.refs); // BDI_GROUPS already lists Situations last, as the Why tab does
}

// ── t/778: the debate's compact Why panel ────────────────────────────────

/** A node's label: its own, else resolved from the taxonomy. A missing node reads "No longer in
 *  the taxonomy" once the taxonomy has loaded; while it loads the row offers a neutral toggle. */
function useCompactLabel(taxRef: TaxonomyRef): { text: string; missing: boolean } {
  const resolved = getNodeLabel(taxRef.node_id);
  const isMissing = !taxRef.label && resolved === taxRef.node_id;
  // The topic's own camps decide when the taxonomy has loaded (t/2187), not a hard-coded list of the three AI camps.
  const { campKeys } = useTopic();
  const taxonomyLoaded = useTaxonomyStore(s => taxonomyLoadedFor(s, campKeys));
  if (!isMissing) return { text: taxRef.label || resolved, missing: false };
  return { text: taxonomyLoaded ? 'No longer in the taxonomy' : 'Why this node', missing: taxonomyLoaded };
}

interface CompactRowProps {
  id: string;
  label: string;
  missing?: boolean;
  relevance: string | null | undefined;
  color?: string;
  primary?: boolean;
  sit?: boolean;
  detailOpen: boolean;
  onOpenDetail: (anchor: HTMLElement) => void;
  /** t/1615: the explanation is open. The panel owns it (so Expand all / Collapse all can reach every row). */
  expanded: boolean;
  onToggleExpanded: () => void;
  /** t/1443: true = the explanation is a disclosure under the title line, closed by default (the debate Why tab);
   *  false = the t/1308 layout, the sentence always shown (Chat's own replies). */
  collapsible?: boolean;
  /** Closes this row's node popup; a row that closes its explanation closes a popup opened from it (t/1369 rule, per row). */
  onCloseDetail?: () => void;
  /** t/3305: a taxonomy node's source glyph. */
  mark?: React.ReactNode;
}

/** One row (t/1308): the id and the label are ONE button that opens the node's popup. t/1443 (PI, Design t/1443#2): when
 *  collapsible, a caret button at the row's start toggles the explanation under the title line, closed by default and
 *  hidden while closed; the two actions never share a target. Rows toggle independently and are not remembered. */
function CompactRow(p: CompactRowProps) {
  const { expanded } = p;
  const bodyId = useId();
  const disclosure = !!p.collapsible && !!p.relevance;
  const toggle = () => {
    if (expanded && p.detailOpen) p.onCloseDetail?.();
    p.onToggleExpanded();
  };
  return (
    <div className={`debate-why-row${p.detailOpen ? ' debate-reasoning-item--open' : ''}${p.sit && p.detailOpen ? ' taxrefs-item-sit' : ''}${disclosure && expanded ? ' debate-why-row--open' : ''}`}>
      <div className="debate-why-row-line">
        {disclosure && (
          <button
            type="button"
            className="debate-why-row-caret"
            aria-expanded={expanded}
            aria-controls={bodyId}
            aria-label={`${expanded ? 'Hide' : 'Show'} explanation: ${p.label}`}
            onClick={toggle}
          >
            <span className="debate-why-row-caret-glyph" aria-hidden="true">▸</span>
          </button>
        )}
        {p.primary && <span className="debate-reasoning-primary" title="Primary reference" aria-label="Primary reference">★</span>}
        <button
          type="button"
          className={`debate-why-row-trigger${p.sit ? ' taxrefs-node-sit' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={p.detailOpen}
          onClick={e => p.onOpenDetail(e.currentTarget)}
        >
          {/* eslint-disable-next-line local/no-inline-style -- dynamic POV color from nodeIdToTab */}
          <span className="debate-reasoning-node" style={p.color ? { color: p.color } : undefined}>{p.id}</span>{' '}
          {p.mark}
          <span className={`debate-why-row-label${p.missing ? ' debate-reasoning-label--missing' : ''}`}>{p.label}</span>
        </button>
      </div>
      {p.relevance && <p id={bodyId} className="debate-why-row-text" hidden={disclosure && !expanded}><GlossaryText text={p.relevance} /></p>}
    </div>
  );
}

/** A group heading line (t/778, t/1308), used where the groups are not collapsible. `action` sits at its right end (t/1615). */
function WhyHeading({ label, action }: { label: string; action?: React.ReactNode }) {
  return (
    <div className="debate-why-head">
      <span className="taxrefs-bdi-group-label">{label}</span>
      {action}
    </div>
  );
}

/** t/1443 (PI, Design t/1443#2; amends t/1369): a Why group (BDI, Situations, Policy actions) is a plain, always-open
 *  heading with its count ('BDI (4)'): no caret, no preview line. What collapses is each ROW (CompactRow). */
function WhyGroup({ ariaLabel, className, plainLabel, action, children }: {
  ariaLabel: string;
  className: string;
  plainLabel: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className={className} role="group" aria-label={ariaLabel}>
      <WhyHeading label={plainLabel} action={action} />
      {children}
    </div>
  );
}

/** The open popup: which node, and the row button it is anchored to (focus returns there on close). */
interface OpenNode { id: string; anchor: HTMLElement }

interface CompactListProps {
  open: OpenNode | null;
  openNode: (nodeId: string, anchor: HTMLElement) => void;
  /** t/1615: which rows' explanations are open, by row key, and the toggle. */
  openRows: ReadonlySet<string>;
  toggleRow: (key: string) => void;
}

/** Row keys: a taxonomy node is its id; a policy action is its id and position (the same action can repeat). */
const taxRowKey = (nodeId: string): string => `n:${nodeId}`;
const polRowKey = (id: string, i: number): string => `p:${id}:${i}`;

function CompactBdiRef({ taxRef, open, openNode, closeNode, collapsible, openRows, toggleRow }: CompactListProps & { taxRef: TaxonomyRef; closeNode: () => void; collapsible: boolean }) {
  const { text, missing } = useCompactLabel(taxRef);
  const { colorVar } = nodeIdToTab(taxRef.node_id, useTopic());
  return (
    <CompactRow
      id={taxRef.node_id} label={text} missing={missing} relevance={taxRef.relevance} color={colorVar} primary={!!taxRef.primary}
      mark={<SourceRowMark nodeId={taxRef.node_id} />}
      sit={taxRef.node_id.startsWith('sit-')}
      detailOpen={open?.id === taxRef.node_id} onOpenDetail={anchor => openNode(taxRef.node_id, anchor)}
      collapsible={collapsible} onCloseDetail={closeNode}
      expanded={openRows.has(taxRowKey(taxRef.node_id))} onToggleExpanded={() => toggleRow(taxRowKey(taxRef.node_id))}
    />
  );
}

function CompactPolicyRefs({ polRefs, open, openNode, closeNode, collapsible, openRows, toggleRow, action }: CompactListProps & { polRefs: PolicyRefEntry[]; closeNode: () => void; collapsible: boolean; action?: React.ReactNode }) {
  const resolved = polRefs.map(resolvePolRef);
  return (
    <WhyGroup
      className="taxrefs-policy-refs"
      ariaLabel={`Policy actions, ${polRefs.length} ${polRefs.length === 1 ? 'action' : 'actions'}`}
      plainLabel={`Policy actions (${polRefs.length})`}
      action={action}
    >
      {resolved.map(({ id, relevance }, i) => (
        <CompactRow
          key={`${id}-${i}`} id={id} label={getPolicyAction(id)} relevance={relevance ?? "Policy action referenced by this debater's argument"} sit
          detailOpen={open?.id === id} onOpenDetail={anchor => openNode(id, anchor)}
          collapsible={collapsible} onCloseDetail={closeNode}
          expanded={openRows.has(polRowKey(id, i))} onToggleExpanded={() => toggleRow(polRowKey(id, i))}
        />
      ))}
    </WhyGroup>
  );
}

/** t/1615 (PI; Design t/1615): which rows' explanations are open, lifted to the panel, and the one 'Expand all' / 'Collapse all' control that
 *  reaches every group. It reads 'Collapse all' only when every row is open, shows only with two or more rows, and a collapse closes a popup
 *  opened from a row the same way that row's own toggle does (the t/1369 rule). */
function useExpandAll({ refs, polRefs, open, closeNode, listId, collapsible }: {
  refs: TaxonomyRef[]; polRefs: PolicyRefEntry[]; open: OpenNode | null; closeNode: () => void; listId: string; collapsible: boolean;
}): { openRows: ReadonlySet<string>; toggleRow: (key: string) => void; expandAction: React.ReactNode } {
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set());
  const toggleRow = useCallback((key: string) => setOpenRows(prev => { const n = new Set(prev); if (n.has(key)) n.delete(key); else n.add(key); return n; }), []);
  // Only a row with an explanation has a disclosure; policy rows always do (a default sentence stands in).
  const rowKeys = useMemo(() => [
    ...refs.filter(r => !!r.relevance).map(r => taxRowKey(r.node_id)),
    ...polRefs.map((p, i) => polRowKey(resolvePolRef(p).id, i)),
  ], [refs, polRefs]);
  const allOpen = rowKeys.length > 0 && rowKeys.every(k => openRows.has(k));
  const toggleAll = () => {
    if (allOpen) {
      // The open popup's row is among the expanded ones: closing it with the row's explanation matches the row's own toggle.
      if (open) closeNode();
      setOpenRows(new Set());
    } else {
      setOpenRows(new Set(rowKeys));
    }
  };
  const expandAction = collapsible && rowKeys.length >= 2
    ? <button type="button" className="debate-why-expand-all" aria-controls={listId} onClick={toggleAll}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
    : undefined;
  return { openRows, toggleRow, expandAction };
}

/** t/778 §1: Desires, Intentions and Beliefs run as one list with no group headings (the id
 *  carries the category). Situations and policy actions keep theirs, as they are not BDI. */
function CompactBdiBody({ refs, polRefs, open, openNode, closeNode, listId, collapsible }: Omit<CompactListProps, 'openRows' | 'toggleRow'> & {
  collapsible: boolean;
  refs: TaxonomyRef[];
  polRefs: PolicyRefEntry[];
  closeNode: () => void;
  listId: string;
}) {
  const groups = useMemo(() => groupRefsByBdi(refs), [refs]);
  const bdiRefs = groups.filter(g => g.key !== 'situations').flatMap(g => g.refs);
  const sitRefs = groups.find(g => g.key === 'situations')?.refs ?? [];
  const { openRows, toggleRow, expandAction } = useExpandAll({ refs, polRefs, open, closeNode, listId, collapsible });
  const row = (taxRef: TaxonomyRef) => <CompactBdiRef key={taxRef.node_id} taxRef={taxRef} open={open} openNode={openNode} closeNode={closeNode} collapsible={collapsible} openRows={openRows} toggleRow={toggleRow} />;
  // The control sits on the first group's heading line, whichever group that is.
  const firstGroup = bdiRefs.length > 0 ? 'bdi' : sitRefs.length > 0 ? 'sit' : 'pol';
  return (
    <div className="debate-reasoning-section-body" id={listId}>
      {bdiRefs.length > 0 && (
        <WhyGroup className="taxrefs-bdi-group" ariaLabel="BDI nodes" plainLabel={`BDI (${bdiRefs.length})`} action={firstGroup === 'bdi' ? expandAction : undefined}>
          {bdiRefs.map(row)}
        </WhyGroup>
      )}
      {sitRefs.length > 0 && (
        <WhyGroup className="taxrefs-bdi-group" ariaLabel={`Situations, ${sitRefs.length} node${sitRefs.length === 1 ? '' : 's'}`} plainLabel={`Situations (${sitRefs.length})`} action={firstGroup === 'sit' ? expandAction : undefined}>
          {sitRefs.map(row)}
        </WhyGroup>
      )}
      {polRefs.length > 0 && <CompactPolicyRefs polRefs={polRefs} open={open} openNode={openNode} closeNode={closeNode} collapsible={collapsible} openRows={openRows} toggleRow={toggleRow} action={firstGroup === 'pol' ? expandAction : undefined} />}
      {open && <WhyNodePopover key={open.id} nodeId={open.id} anchor={open.anchor} onClose={closeNode} />}
    </div>
  );
}

/**
 * t/4625, t/778: the standalone "Why" tab — a statement's BDI grounding on its own, via
 * BdiSectionBody. AC5: a statement with no BDI refs (e.g. the System entry) shows a short
 * empty-state line, not an empty pane. (How→Plan used to also show this in a collapsible BDI
 * section; removed as redundant with this always-visible view, t/4625#10.)
 */
export function BdiGroundingView({ refs, policyRefs, metaPolicyRefs, emptyText = 'No BDI grounding for this statement.', collapsibleGroups = false }: {
  refs: TaxonomyRef[];
  /** t/1443 (amends t/1369): each ROW's explanation is a disclosure, closed by default; the group headings are plain. The debate
   *  Why tab and Chat's community view pass true; Chat's own replies keep the t/1308 layout. */
  collapsibleGroups?: boolean;
  policyRefs?: PolicyRefEntry[];
  metaPolicyRefs?: PolicyRefEntry[];
  /** t/187: empty-state line; Chat passes its own wording (t/167#3). */
  emptyText?: string;
}) {
  const [open, setOpen] = useState<OpenNode | null>(null);
  // t/1308: a second press on the open row closes it; a press on another row replaces the popup.
  const openNode = (id: string, anchor: HTMLElement) => setOpen(prev => (prev?.id === id ? null : { id, anchor }));
  const closeNode = useCallback(() => setOpen(null), []);
  const polRefs = metaPolicyRefs || policyRefs || [];
  const listId = useId();
  if (refs.length === 0 && polRefs.length === 0) {
    return <p className="taxrefs-why-empty">{emptyText}</p>;
  }
  return <CompactBdiBody refs={refs} polRefs={polRefs} open={open} openNode={openNode} closeNode={closeNode} listId={listId} collapsible={collapsibleGroups} />;
}

function ReasoningList({ briefStage, planStage, entry }: {
  entry?: TranscriptEntry;
  briefStage?:{ stage: string; raw_response: string; work_product: Record<string, unknown> };
  planStage?: { stage: string; raw_response: string; work_product: Record<string, unknown> };
}) {
  return (
    <div className="debate-reasoning-list">
      {briefStage && <BriefSection briefStage={briefStage} />}
      {planStage && <PlanSection planStage={planStage} entry={entry} />}
    </div>
  );
}

/**
 * t/4514: the inline Explain panel's open/close state, shared by the card's "Explain" button
 * (whole-exchange scope) and the right-click "Explain…" on a selection within this entry (scoped
 * to that selection via the explainRequestBus). Extracted from TaxonomyRefsSection to keep that
 * component's complexity under the file's budget.
 */
function useExplainPanel(entry: TranscriptEntry | undefined) {
  const seats = useTopicSeats();
  const campLabels = seats.map(s => s.label);
  // `explainKey` bumps on every (re)open so the panel remounts and fetches fresh — including when
  // a selection-scoped request arrives while the whole-exchange explanation is already open, or
  // vice versa.
  const [explainScope, setExplainScope] = useState<{ prompt: string; label: string } | null>(null);
  const [explainKey, setExplainKey] = useState(0);

  const openExplain = (scope: { prompt: string; label: string }) => {
    setExplainScope(scope);
    setExplainKey(k => k + 1);
  };
  const closeExplain = () => setExplainScope(null);

  const handleExplainClick = () => {
    if (!entry) return;
    if (explainScope) { closeExplain(); return; } // toggle: already open → collapse
    openExplain({ prompt: buildExplainPrompt(entry, campLabels), label: 'this exchange' });
  };

  // The right-click "Explain…" on a selection within this entry opens the SAME inline panel,
  // scoped to the selection rather than the whole exchange (t/4514 scoping rule).
  useEffect(() => {
    if (!entry) return;
    return registerExplainTarget(entry.id, ({ text }) => {
      openExplain({ prompt: buildSelectionExplainPrompt(text, campLabels), label: 'this selection' });
    });
  }, [entry, seats]);

  return { explainScope, explainKey, handleExplainClick, closeExplain };
}

/** Isolates the explainScope && <ExplainPanel> branch in its own function, out of
 *  TaxonomyRefsSection's complexity count (local/complexity-budget). */
function ExplainPanelSlot({ explainScope, explainKey, onClose }: {
  explainScope: { prompt: string; label: string } | null;
  explainKey: number;
  onClose: () => void;
}) {
  if (!explainScope) return null;
  return <ExplainPanel key={explainKey} prompt={explainScope.prompt} scopeLabel={explainScope.label} onClose={onClose} />;
}

export function TaxonomyRefsSection({ refs, policyRefs, metaPolicyRefs, entry, stageDiagnostics, forceExpanded }: {
  refs: TaxonomyRef[];
  policyRefs?: PolicyRefEntry[];
  metaPolicyRefs?: PolicyRefEntry[];
  entry?: TranscriptEntry;
  stageDiagnostics?: { stage: string; raw_response: string; work_product: Record<string, unknown> }[];
  forceExpanded?: boolean;
}) {
  const [caveatsExpanded, setCaveatsExpanded] = useState(false);
  const evidence = useEvidenceDisclosure(entry);
  const { explainScope, explainKey, handleExplainClick, closeExplain } = useExplainPanel(entry);
  // Selected PLAN-view taxonomy anchor → shows its POV details inline (t/1724).
  const polRefs = metaPolicyRefs || policyRefs || [];

  const briefStage = stageDiagnostics?.find(s => s.stage === 'brief');
  const planStage = stageDiagnostics?.find(s => s.stage === 'plan');
  const hasDiagSections = !!(briefStage || planStage);
  const hasReasoning = refs.length > 0 || polRefs.length > 0 || hasDiagSections;

  if (!hasReasoning && !entry) return null;

  return (
    <div className="debate-taxonomy-refs-section">
      <RefsHeader
        entry={entry}
        explainOpen={!!explainScope}
        onExplain={handleExplainClick}
        onToggleCaveats={() => setCaveatsExpanded(e => !e)}
        evidenceOpen={evidence.open}
        onToggleEvidence={evidence.toggle}
      />
      <EvidenceSlot entry={entry} disclosure={evidence} />
      <ExplainPanelSlot explainScope={explainScope} explainKey={explainKey} onClose={closeExplain} />
      {caveatsExpanded && entry?.caveats && entry.caveats.length > 0 && <CaveatsBox caveats={entry.caveats} />}
      {forceExpanded && (
        <ReasoningList
          briefStage={briefStage}
          planStage={planStage}
          entry={entry}
        />
      )}
    </div>
  );
}
