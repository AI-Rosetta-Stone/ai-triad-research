// t/469: per-statement HOW, Layout A (docs/ux/debate-statement-how.md). The Openings card vocabulary
// (claim grid, lens cards, assumption cards, More) over a statement's own data. Each part is shown
// only where its field exists; no plan-stage section is used.

import type { ArgumentNetworkNode, ArgumentNetworkEdge, TranscriptEntry } from '../../types/debate';
import type { VocabResolution } from '../../utils/vocabularyAnnotations';
import { buildStatementHow, readDebateHow, statementCounts, type StatementHowModel } from './statementHow';
import { ClaimRow } from './StatementHowClaims';
import { anLabel } from './anLabel';
import { HowVocabulary } from './StatementHowSections';
import { speakerLabel } from './utils';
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
  const linked = (target: string | undefined) => (target ? `→ ${anLabel(target, speakerOf(target))}` : undefined);
  return (
    <div className="sh-moves" aria-label="Planned moves">
      <span className="sh-moves-label">Planned moves</span>
      {moves.map((m, i) => (
        <div key={i} className="sh-move-row">
          <span className="sh-move-chip">
            {m.move}{linked(m.target) && <span className="sh-move-target"> {linked(m.target)}</span>}
          </span>
          {m.detail && <p className="sh-move-detail">{m.detail}</p>}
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
          <p className="claim-map-assumption-text">{a.assumption}</p>
          {a.if_wrong && <p className="sh-if-wrong"><strong>If wrong:</strong> {a.if_wrong}</p>}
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
        {items.map((s, i) => <li key={i}>{s}</li>)}
      </ul>
    </details>
  );
}

export function StatementHowLayout({ entry, debate, vocabResolutions, meta }: {
  entry: TranscriptEntry;
  debate: StatementHowDebate | null | undefined;
  vocabResolutions: VocabResolution[] | undefined;
  meta: Record<string, unknown> | undefined;
}) {
  const { nodes, edges } = readDebateHow(debate);
  if (!nodes || nodes.length === 0) return <div className="claims-empty">No argument network yet</div>;
  const model = buildStatementHow(entry, nodes, edges, debate?.transcript);
  const ambiguities = meta?.vocabulary_ambiguities as { colloquial: string; offset?: number }[] | undefined;
  const counts = statementCounts(model);
  return (
    <div className="sh-layout">
      <header className="sh-header">
        <div className="claim-map-eyebrow">{speakerLabel(entry.speaker).toUpperCase()} · STATEMENT</div>
        {counts && <div className="claim-map-counts">{counts}</div>}
        {model.focus && <div className="sh-focus"><strong>Focus:</strong> {model.focus}</div>}
        {model.moves.length > 0 && <HowMoves moves={model.moves} nodes={nodes} />}
      </header>

      {model.claims.length === 0 ? (
        <div className="claims-empty">No claims extracted for this statement</div>
      ) : (
        <ol className="claim-map-grid sh-claims" aria-label="Claims and their attacks and supports">
          {model.claims.map(claim => <ClaimRow key={claim.node.id} claim={claim} />)}
        </ol>
      )}

      {model.assumptions.length > 0 && <HowAssumptions assumptions={model.assumptions} />}
      {model.anticipated.length > 0 && <HowAnticipated items={model.anticipated} />}
      <HowVocabulary entry={entry} vocabResolutions={vocabResolutions} ambiguities={ambiguities} />
    </div>
  );
}
