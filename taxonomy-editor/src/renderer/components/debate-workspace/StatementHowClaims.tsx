// t/469: the claim rows of the per-statement HOW (docs/ux/debate-statement-how.md): a claim, and its
// attacks and supports, collapsed to three per claim with "Show N more". Claims are labelled by their
// argument-graph node id (AN-n, or the node's own id for D-n and user-seed-n).

import { lazy, Suspense, useState } from 'react';
import { collapseItems, type StatementHowClaim, type StatementHowItem } from './statementHow';
import { anLabel } from './anLabel';
import '../../utils/colorizePov.css';
import './StatementHowLayout.css';
// Loaded on first open, so this module does not evaluate the taxonomy-store chain on render.
const TaxNodeDetail = lazy(() => import('../shared/TaxNodeDetail').then(m => ({ default: m.TaxNodeDetail })));

const COLLAPSE_AT = 3;

const POV_LABEL: Record<NonNullable<StatementHowItem['speaker']>, string> = {
  accelerationist: 'Accelerationist',
  safetyist: 'Safetyist',
  skeptic: 'Skeptic',
};

/** The visible card label: "ATTACKED BY SAF-AN-42", or "ATTACKED BY AN-42" when the attacker is not a POV speaker.
 *  The attacked claim's id and the camp name are dropped: the claim card sits beside it and the id prefix names the camp (t/988). */
export function pairLabel(item: StatementHowItem): string {
  const verb = item.kind === 'attacks' ? 'ATTACKED' : 'SUPPORTED';
  const by = item.speaker ? anLabel(item.id, item.speaker) : item.id;
  return `${verb} BY ${by}`;
}

/** The accessible name keeps the camp: "Attacked by Safetyist, SAF-AN-42". */
export function pairAriaLabel(item: StatementHowItem): string {
  const verb = item.kind === 'attacks' ? 'Attacked' : 'Supported';
  return item.speaker ? `${verb} by ${POV_LABEL[item.speaker]}, ${anLabel(item.id, item.speaker)}` : `${verb} by ${item.id}`;
}

const POV_CLASS: Record<NonNullable<StatementHowItem['speaker']>, string> = {
  accelerationist: 'pov-acc',
  safetyist: 'pov-saf',
  skeptic: 'pov-skp',
};

/** pairLabel as rendered: the attacker id carries its camp colour (t/845, t/988); screen readers get pairAriaLabel instead. */
export function PairLabel({ item }: { item: StatementHowItem }) {
  const verb = item.kind === 'attacks' ? 'ATTACKED' : 'SUPPORTED';
  return (
    <>
      <span aria-hidden="true">
        {`${verb} BY `}
        {item.speaker
          ? <span className={`pov-name sh-pair-id ${POV_CLASS[item.speaker]}`}>{anLabel(item.id, item.speaker)}</span>
          : <span className="sh-pair-id">{item.id}</span>}
      </span>
      <span className="sh-sr-only">{pairAriaLabel(item)}</span>
    </>
  );
}

const NO_ANCHOR_REASON: Record<string, string> = {
  novel_argument: 'novel argument',
  direction_mismatch: 'direction mismatch',
  no_embedding: 'no embedding',
};

/** The chip for a claim with no BDI anchor of its own, with the reason. */
export function noAnchorText(reason: string | undefined): string {
  return `No BDI anchor: ${reason ? (NO_ANCHOR_REASON[reason] ?? reason) : 'not attributed'}`;
}

/** One claim and its attacks and supports. The first three are shown; the rest sit behind "Show N more".
 *  The anchor chip (the claim's first taxonomy reference, as on Openings) toggles the node detail inline. */
export function ClaimRow({ claim }: { claim: StatementHowClaim }) {
  const [expanded, setExpanded] = useState(false);
  const [anchorOpen, setAnchorOpen] = useState(false);
  const items: StatementHowItem[] = [...claim.attacks, ...claim.supports];
  const { shown, hidden } = collapseItems(items, COLLAPSE_AT);
  const visible = expanded ? items : shown;
  const claimId = anLabel(claim.node.id, claim.node.speaker);
  // t/989: the anchor is this claim's own attribution. taxonomy_refs[0] is the statement's ref, shared by every claim
  // in the turn, so it is never a fallback: an unattributed claim says so, with the reason.
  const attr = claim.node.claim_taxonomy_attribution;
  const anchor = attr && !attr.unattributed_reason && attr.primary_ref ? attr.primary_ref : undefined;
  return (
    <li className="claim-map-row">
      <div className="claim-map-claim-col">
        <div className="claim-map-claim-card">
          <div className="claim-map-claim-badge">{claimId}</div>
          <p className="claim-map-claim-point">{claim.node.text ?? ''}</p>
          {!anchor && <span className="sh-no-anchor-chip">{noAnchorText(attr?.unattributed_reason)}</span>}
          {anchor && (
            <button
              type="button"
              className="claim-map-anchor-chip"
              aria-expanded={anchorOpen}
              onClick={() => setAnchorOpen(o => !o)}
            >
              {anchor}
            </button>
          )}
        </div>
        {anchorOpen && anchor && (
          <Suspense fallback={null}>
            <TaxNodeDetail nodeId={anchor} onClose={() => setAnchorOpen(false)} />
          </Suspense>
        )}
      </div>
      <div className="sh-item-col" role="group" aria-label={items.length === 0 ? `No attack mapped to ${claimId}` : `Attacks and supports on ${claimId}`}>
        {items.length === 0 && (
          <div className="claim-map-no-attack">
            <p className="claim-map-no-attack-title">No attack mapped to {claimId}</p>
          </div>
        )}
        {visible.map(item => <HowItemCard key={item.id} item={item} />)}
        {!expanded && hidden > 0 && (
          <button type="button" className="sh-show-more" aria-expanded={false} onClick={() => setExpanded(true)}>
            Show {hidden} more
          </button>
        )}
      </div>
    </li>
  );
}

function HowItemCard({ item }: { item: StatementHowItem }) {
  if (item.kind === 'attacks') {
    return (
      <div className="claim-map-attack-card">
        <div className="claim-map-attack-eyebrow"><PairLabel item={item} /></div>
        <p className="claim-map-attack-text">{item.text}</p>
        <div className="claim-map-attack-footer">
          <span className="claim-map-attack-status">Unverified</span>
        </div>
      </div>
    );
  }
  return (
    <div className="sh-support-card">
      <div className="sh-support-eyebrow"><PairLabel item={item} /></div>
      <p className="sh-support-text">{item.text}</p>
    </div>
  );
}
