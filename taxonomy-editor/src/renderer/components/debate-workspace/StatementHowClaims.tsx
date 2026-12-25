// t/469: the claim rows of the per-statement HOW (docs/ux/debate-statement-how.md): a claim, and its
// attacks and supports, collapsed to three per claim with "Show N more". Claims are labelled by their
// argument-graph node id (AN-n, or the node's own id for D-n and user-seed-n).

import { Fragment, useState } from 'react';
import { collapseItems, orderItems, isConcedeThenAttack, type StatementHowClaim, type StatementHowItem } from './statementHow';
import { anLabel } from './anLabel';
import { GlossaryText } from './glossary/glossarySlice';
import '../../utils/colorizePov.css';
import './StatementHowLayout.css';
import { useTopic } from '../../topic/TopicProvider';
import { normalizeSteelmanTargetIn } from '@lib/debate/steelman';
import type { TopicContext } from '@lib/topic/browser';
import { campNameStyle } from './campText';
import { NodePopupButton } from './NodePopupButton';
import { ClaimStrengthLine } from './ClaimStrengthLine';
import { AttackStatusPill, ExplainedChip } from './AttackStatusPill';

const COLLAPSE_AT = 3;

/** t/1343, t/1361: the attack type as a small tag on the 'Attacked by' card. The tag is the term; its plain-words gloss
 *  (Comp-Linguist p/415#2, from the engine's own definitions) shows on hover, focus and tap. No tag when the edge has
 *  no attack_type. A stored 'rebut' may be the engine's fallback for a missing or invalid type (processClaims.ts), so
 *  it is shown as stored and its explanation says so. */
export const ATTACK_TYPE_LABEL: Record<NonNullable<StatementHowItem['attackType']>, string> = {
  rebut: 'Rebuts',
  undercut: 'Undercuts',
  undermine: 'Undermines',
};

export const ATTACK_TYPE_EXPLANATION: Record<NonNullable<StatementHowItem['attackType']>, string> = {
  rebut: 'Rebuts: says the claim is false. The engine also records this type when it could not tell which kind of attack it was, so it can be a default.',
  undercut: 'Undercuts: says the reasons given do not lead to the claim. The claim itself could still be true.',
  undermine: 'Undermines: doubts something the claim relies on.',
};

/** t/1343: the note under a claim that both supports and attacks the same target. Order-free wording (Comp-Linguist
 *  p/415#2): the two edges record no order or intent, so the note does not say 'concedes, then attacks'. */
export const CONCEDE_THEN_ATTACK_NOTE = 'This claim both supports and attacks the same claim.';

type Camps = readonly { key: string; prefix: string; label: string }[];
const campLabel = (camps: Camps, key: string): string => camps.find(c => c.key === key)?.label ?? key;

/** The visible card label: "ATTACKED BY SAF-AN-42", or "ATTACKED BY AN-42" when the attacker is not a POV speaker.
 *  The attacked claim's id and the camp name are dropped: the claim card sits beside it and the id prefix names the camp (t/988). */
export function pairLabel(item: StatementHowItem, camps: Camps): string {
  const verb = item.kind === 'attacks' ? 'ATTACKED' : 'SUPPORTED';
  const by = anLabel(item.id, item.speaker, camps);
  return `${verb} BY ${by}`;
}

/** The accessible name keeps the camp: "Attacked by Safetyist, SAF-AN-42". */
export function pairAriaLabel(item: StatementHowItem, camps: Camps): string {
  const verb = item.kind === 'attacks' ? 'Attacked' : 'Supported';
  return item.speaker ? `${verb} by ${campLabel(camps, item.speaker)}, ${anLabel(item.id, item.speaker, camps)}` : `${verb} by ${item.id}`;
}

/** t/1315: the link's accessible name: "Go to Accelerationist claim ACC-AN-11", or "Go to claim AN-42" for a non-POV speaker. */
export function goToClaimLabel(item: StatementHowItem, camps: Camps): string {
  return item.speaker ? `Go to ${campLabel(camps, item.speaker)} claim ${anLabel(item.id, item.speaker, camps)}` : `Go to claim ${item.id}`;
}

/** Jumps to a claim card: the node id and the statement (transcript entry) that holds it. */
export type GoToClaim = (nodeId: string, entryId: string) => void;

/** pairLabel as rendered: the attacker id carries its camp colour (t/845, t/988); screen readers get pairAriaLabel instead.
 *  t/1315: when the claim's statement is loaded and a jump handler is given, the id is a link to that claim card. */
export function PairLabel({ item, onGoToClaim }: { item: StatementHowItem; onGoToClaim?: GoToClaim }) {
  const verb = item.kind === 'attacks' ? 'ATTACKED' : 'SUPPORTED';
  const camps = useTopic().camps;
  const idText = anLabel(item.id, item.speaker, camps);
  const prefix = item.speaker ? camps.find(c => c.key === item.speaker)?.prefix : undefined;
  const idClass = prefix ? 'pov-name sh-pair-id' : 'sh-pair-id';
  const idStyle = prefix ? campNameStyle(prefix) : undefined;
  const entryId = item.entryId;
  if (onGoToClaim && entryId) {
    return (
      <>
        <span aria-hidden="true">{`${verb} BY `}</span>
        <span className="sh-sr-only">{item.kind === 'attacks' ? 'Attacked by' : 'Supported by'}</span>
        <button type="button" className={`${idClass} sh-pair-link`} style={idStyle} aria-label={goToClaimLabel(item, camps)}
          onClick={(e) => { e.stopPropagation(); onGoToClaim(item.id, entryId); }}>
          {idText}
        </button>
      </>
    );
  }
  return (
    <>
      <span aria-hidden="true">
        {`${verb} BY `}
        <span className={idClass} style={idStyle}>{idText}</span>
      </span>
      <span className="sh-sr-only">{pairAriaLabel(item, camps)}</span>
    </>
  );
}

/** The DOM id of a claim card, the target of a claim link (t/1315). Node ids are unique in a debate's network. */
export const claimCardId = (nodeId: string) => `sh-claim-${nodeId}`;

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
 *  The anchor chip (the claim's own taxonomy attribution) opens the node popup (t/1327). */
/** t/3043: what a card says when its claim restates another camp's view (`steelman_of`), or null. A check that found the
 *  claim misrepresents that camp says "Misstates" (Design, p/14#766); faithful or unchecked says "Retells". */
export function retoldViewText(node: StatementHowClaim['node'], ctx: TopicContext): string | null {
  const target = normalizeSteelmanTargetIn(ctx, node.steelman_of, node.speaker).target;
  if (!target) return null;
  const label = ctx.campByKey(target)?.label ?? target;
  return `${node.steelman_check?.verdict === 'diverges' ? 'Misstates' : 'Retells'} the ${label} view`;
}

export function ClaimRow({ claim, onGoToClaim }: { claim: StatementHowClaim; onGoToClaim?: GoToClaim }) {
  const [expanded, setExpanded] = useState(false);
  const topic = useTopic();
  const retold = retoldViewText(claim.node, topic);
  const items: StatementHowItem[] = orderItems(claim.attacks, claim.supports);
  const { shown, hidden } = collapseItems(items, COLLAPSE_AT);
  const visible = expanded ? items : shown;
  const claimId = anLabel(claim.node.id, claim.node.speaker, topic.camps);
  // t/989: the anchor is this claim's own attribution. taxonomy_refs[0] is the statement's ref, shared by every claim
  // in the turn, so it is never a fallback: an unattributed claim says so, with the reason.
  const attr = claim.node.claim_taxonomy_attribution;
  const anchor = attr && !attr.unattributed_reason && attr.primary_ref ? attr.primary_ref : undefined;
  return (
    <li className="claim-map-row">
      <div className="claim-map-claim-col">
        {/* t/1315: a claim link's target. Focusable from script only; the badge is its heading. */}
        <div className="claim-map-claim-card" id={claimCardId(claim.node.id)} tabIndex={-1} {...(retold ? { 'aria-label': `${claimId}, ${retold.charAt(0).toLowerCase()}${retold.slice(1)}` } : { 'aria-labelledby': `${claimCardId(claim.node.id)}-h` })}>
          <div className="claim-map-claim-badge" role="heading" aria-level={4} id={`${claimCardId(claim.node.id)}-h`}>{claimId}</div>
          {retold && <span className="sh-retold-badge">{retold}</span>}
          <p className="claim-map-claim-point"><GlossaryText text={claim.node.text ?? ''} /></p>
          <ClaimStrengthLine node={claim.node} />
          {!anchor && <span className="sh-no-anchor-chip">{noAnchorText(attr?.unattributed_reason)}</span>}
          {anchor && (
            <NodePopupButton nodeId={anchor} className="claim-map-anchor-chip" />
          )}
        </div>
      </div>
      <div className="sh-item-col" role="group" aria-label={items.length === 0 ? `No attack mapped to ${claimId}` : `Attacks and supports on ${claimId}`}>
        {items.length === 0 && (
          <div className="claim-map-no-attack">
            <p className="claim-map-no-attack-title">No attack mapped</p>
          </div>
        )}
        {/* key: kind + id, since one claim can both attack and support this target (t/1342). */}
        {visible.map((item, i) => (
          <Fragment key={`${item.kind}-${item.id}`}>
            <HowItemCard item={item} onGoToClaim={onGoToClaim} />
            {isConcedeThenAttack(visible, i) && <p className="sh-pair-note">{CONCEDE_THEN_ATTACK_NOTE}</p>}
          </Fragment>
        ))}
        {!expanded && hidden > 0 && (
          <button type="button" className="sh-show-more" aria-expanded={false} onClick={() => setExpanded(true)}>
            Show {hidden} more
          </button>
        )}
      </div>
    </li>
  );
}

function HowItemCard({ item, onGoToClaim }: { item: StatementHowItem; onGoToClaim?: GoToClaim }) {
  if (item.kind === 'attacks') {
    return (
      <div className="claim-map-attack-card">
        <div className="claim-map-attack-eyebrow"><PairLabel item={item} onGoToClaim={onGoToClaim} /></div>
        <p className="claim-map-attack-text"><GlossaryText text={item.text} /></p>
        <div className="claim-map-attack-footer">
          {item.attackType && (
            <ExplainedChip className="claim-map-attack-status claim-map-attack-status-btn sh-attack-type" explanation={ATTACK_TYPE_EXPLANATION[item.attackType]}>
              {ATTACK_TYPE_LABEL[item.attackType]}
            </ExplainedChip>
          )}
          <AttackStatusPill status="Unverified" />
        </div>
      </div>
    );
  }
  return (
    <div className="sh-support-card">
      <div className="sh-support-eyebrow"><PairLabel item={item} onGoToClaim={onGoToClaim} /></div>
      <p className="sh-support-text"><GlossaryText text={item.text} /></p>
    </div>
  );
}
