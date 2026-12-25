// t/469: per-statement HOW, Layout A (docs/ux/debate-statement-how.md). The Openings card vocabulary
// (claim grid, lens cards, assumption cards, More) over a statement's own data. Each part is shown
// only where its field exists; no plan-stage section is used.

import type { ArgumentNetworkNode, ArgumentNetworkEdge, TranscriptEntry } from '../../types/debate';
import type { DebateSession } from '../../types/debate';
import { useCommunityDiagnostics, type CommunityDiagnosticsState } from '../debate-diagnostics/community/useCommunityDiagnostics';
import { CommunityDiagnosticsNotice } from '../debate-diagnostics/community/CommunityDiagnosticsNotice';
import { useTopic } from '../../topic/TopicProvider';
import { buildStatementHow, readDebateHow, statementCounts, withPlanStage, type StatementHowModel } from './statementHow';
import { ClaimRow, type GoToClaim } from './StatementHowClaims';
import { anLabel } from './anLabel';
import { GlossaryText } from './glossary/glossarySlice';
import { ExplainedChip } from './AttackStatusPill';
import { moveExplanation } from './moveGlossary';
import { entrySpeakerLabel } from './speakerHelpers';
import './TaxonomyRefs.css';
import './StatementHowLayout.css';


/** The debate fields the HOW view reads. */
export interface StatementHowDebate {
  transcript?: TranscriptEntry[];
  argument_network?: { nodes: ArgumentNetworkNode[]; edges: ArgumentNetworkEdge[] };
}

/** Planned moves: one row per move. The chip names the move; its full detail sits beside it (below it
 *  under 767px). The target is shown as its node id, with the camp in front as on the claim cards (t/845). */
function HowMoves({ moves, nodes }: { moves: StatementHowModel['moves']; nodes: ArgumentNetworkNode[] }) {
  // The same label the claim cards use: `SKP-AN-19` for a camp speaker's AN id; anything else as is.
  const speakerOf = (id: string) => nodes.find(n => n.id === id)?.speaker;
  const camps = useTopic().camps;
  // A move with no target carries the literal string 'none' (or blank): show no arrow for it.
  const hasTarget = (t: string | undefined): t is string => !!t && !['none', 'n/a', ''].includes(t.trim().toLowerCase());
  const linked = (target: string | undefined) => (hasTarget(target) ? `→ ${anLabel(target, speakerOf(target), camps)}` : undefined);
  return (
    <div className="sh-moves" aria-label="Planned moves">
      <span className="sh-moves-label">Planned moves</span>
      {moves.map((m, i) => (
        <div key={i} className="sh-move-row">
          {moveExplanation(m.move) ? (
            <ExplainedChip explanation={moveExplanation(m.move)!} className="sh-move-chip">
              {m.move}{linked(m.target) && <span className="sh-move-target"> {linked(m.target)}</span>}
            </ExplainedChip>
          ) : (
            <span className="sh-move-chip">
              {m.move}{linked(m.target) && <span className="sh-move-target"> {linked(m.target)}</span>}
            </span>
          )}
          {m.detail && <p className="sh-move-detail"><GlossaryText text={m.detail} /></p>}
        </div>
      ))}
    </div>
  );
}

function HowAssumptions({ assumptions }: { assumptions: StatementHowModel['assumptions'] }) {
  return (
    <div className="claim-map-assumptions">
      {assumptions.map((a, i) => (
        <div key={i} className="claim-map-assumption-card">
          <div className="claim-map-assumption-eyebrow">ASSUMPTION</div>
          <p className="claim-map-assumption-text"><GlossaryText text={a.assumption} /></p>
          {a.if_wrong && <p className="sh-if-wrong"><strong>If wrong:</strong> <GlossaryText text={a.if_wrong} /></p>}
        </div>
      ))}
    </div>
  );
}

function HowAnticipated({ items }: { items: string[] }) {
  return (
    <details className="claim-map-more" open={items.length <= 2}>
      <summary className="claim-map-more-summary">
        <span className="claim-map-more-toggle" aria-hidden="true" /> Anticipated responses ({items.length})
      </summary>
      <ul className="sh-anticipated">
        {items.map((s, i) => <li key={i}><GlossaryText text={s} /></li>)}
      </ul>
    </details>
  );
}

/** Which How tab this renders: the Plan tab (focus, moves, assumptions, anticipated responses), the Claims tab (the claim cards
 *  with what attacks and supports each), or both together. */
export type HowPart = 'plan' | 'claims' | 'all';

/** The plan header: the eyebrow, the counts, the focus and the moves. Nothing when none of them has content, so it is never a bare eyebrow (t/1465). */
function PlanHeader({ entry, model, counts, nodes }: { entry: TranscriptEntry; model: StatementHowModel; counts: string; nodes: ArgumentNetworkNode[] }) {
  if (!counts && !model.focus && model.moves.length === 0) return null;
  return (
    <header className="sh-header">
      <div className="claim-map-eyebrow">{entrySpeakerLabel(entry).toUpperCase()} · STATEMENT</div>
      {counts && <div className="claim-map-counts">{counts}</div>}
      {model.focus && <div className="sh-focus"><strong>Focus:</strong> <GlossaryText text={model.focus} /></div>}
      {model.moves.length > 0 && <HowMoves moves={model.moves} nodes={nodes} />}
    </header>
  );
}

function ClaimsList({ model, onGoToClaim }: { model: StatementHowModel; onGoToClaim?: GoToClaim }) {
  if (model.claims.length === 0) return <div className="claims-empty">No claims extracted for this statement</div>;
  return (
    <ol className="claim-map-grid sh-claims" aria-label="Claims and their attacks and supports">
      {model.claims.map(claim => <ClaimRow key={claim.node.id} claim={claim} onGoToClaim={onGoToClaim} />)}
    </ol>
  );
}

/** True when a statement recorded nothing for its plan: no focus, moves, assumptions or anticipated responses. The claims count is not plan
 *  content (an opening has claims and no plan), so it does not keep the Plan tab from saying so (t/1629). */
function planIsEmpty(model: StatementHowModel): boolean {
  return !model.focus && model.moves.length === 0 && model.assumptions.length === 0 && model.anticipated.length === 0;
}

/** t/3082: the statement's How model; a published community copy has no plan stage until its diagnostics are fetched. */
function useHowModel(entry: TranscriptEntry, debate: StatementHowDebate | null | undefined, nodes: ArgumentNetworkNode[], edges: ArgumentNetworkEdge[]) {
  const { debate: full, state, retry } = useCommunityDiagnostics((debate ?? null) as DebateSession | null);
  const stages = full?.diagnostics?.entries?.[entry.id]?.stage_diagnostics;
  const model = withPlanStage(buildStatementHow(entry, nodes, edges, debate?.transcript), stages);
  return { model, state, retry };
}

/** A statement with no plan says so (t/1465); while a community copy's diagnostics load, it says that instead. */
function EmptyPlan({ state, retry }: { state: CommunityDiagnosticsState; retry: () => void }) {
  if (state !== 'idle') return <CommunityDiagnosticsNotice state={state} onRetry={retry} />;
  return <div className="claims-empty">No plan was recorded for this statement</div>;
}

export function StatementHowLayout({ entry, debate, onGoToClaim, part = 'all' }: {
  entry: TranscriptEntry;
  debate: StatementHowDebate | null | undefined;
  /** t/1315: jumps to another claim card; without it the attack/support ids are plain text. */
  onGoToClaim?: GoToClaim;
  part?: HowPart;
}) {
  const { nodes: networkNodes, edges } = readDebateHow(debate);
  const nodes = networkNodes ?? [];
  const { model, state, retry } = useHowModel(entry, debate, nodes, edges);
  const showPlan = part !== 'claims';
  const showClaims = part !== 'plan';
  // The claims need the argument network; the plan (focus, moves, assumptions, responses) is the statement's own metadata and does
  // not, so the Plan tab is not hidden behind "No argument network yet" (t/1465).
  if (showClaims && !nodes.length) return <div className="claims-empty">No argument network yet</div>;
  const counts = statementCounts(model);
  if (part === 'plan' && planIsEmpty(model)) return <EmptyPlan state={state} retry={retry} />;
  // t/1465: the Plan tab is never a bare statement header.
  return (
    <div className="sh-layout">
      {showPlan && <PlanHeader entry={entry} model={model} counts={counts} nodes={nodes} />}
      {showClaims && <ClaimsList model={model} onGoToClaim={onGoToClaim} />}
      {showPlan && model.assumptions.length > 0 && <HowAssumptions assumptions={model.assumptions} />}
      {showPlan && model.anticipated.length > 0 && <HowAnticipated items={model.anticipated} />}
      {/* t/1318, t/1321: no vocabulary terms or lineage here; they are the Why view's Vocabulary and Intellectual Lineage tabs. */}
    </div>
  );
}
