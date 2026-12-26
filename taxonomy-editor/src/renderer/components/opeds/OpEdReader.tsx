// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// OpEdReader — renders one op-ed SET as an article (t/2576 PR#1, §6). A multi-voice
// set gets a camp-tab strip (roving-tabindex tablist); a single-voice set renders the
// one article directly with no tab strip (TL ruling t/2576#3). Each article is a
// landmark <article> whose headline is the region's sole <h1>. Grounding ids are real
// <button aria-expanded> disclosures that expand an inline taxonomy-element card.

import { useState, useCallback, useRef, useEffect } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { OpEdSet, OpEdMember, OpEdGroundingRef, PovKey } from '../../../../../lib/oped/types';
import { topicPovMeta } from './povResolve';
import { opedTagScopeText, tagLabelFor } from './opedTagScopeText';
import { registryOrNull } from '../debate/SeatTagPicker';
import { nodeIdToTab } from '../debate-workspace/utils';
import { useTopic } from '../../topic/TopicProvider';
import { WhyNodePopover } from '../debate-workspace/WhyNodePopover';
import { OpEdHowPanel } from './OpEdHowPanel';
import './OpEdReader.css';

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ──────────────────────────────────────────────
// Why row trigger and claims disclosure (t/1539: the same node popup as the debate Why view)
// ──────────────────────────────────────────────

/** The row's one popup trigger: the id (in its camp colour) and the label. Opens WhyNodePopover, which reads the node from the taxonomy store
 *  (lookupPinnedData finds superseded ids, t/4355), so an op-ed citing a superseded node still shows it. */
function GroundingTrigger({ g, open, onToggle }: { g: OpEdGroundingRef; open: boolean; onToggle: (el: HTMLButtonElement) => void }) {
  const topic = useTopic();
  const color = nodeIdToTab(g.node_id, topic).colorVar;
  return (
    <button
      type="button"
      className="oped-grounding-trigger"
      aria-haspopup="dialog"
      aria-expanded={open}
      title={g.node_id}
      onClick={e => onToggle(e.currentTarget)}
    >
      {/* eslint-disable-next-line local/no-inline-style -- dynamic POV color from nodeIdToTab (as the debate Why rows) */}
      <span className="oped-grounding-trigger-id" style={color ? { color } : undefined}>{g.node_id}</span>
      {g.label && <>{' '}<span className="oped-grounding-trigger-label">{g.label}</span></>}
    </button>
  );
}

/** The source claims a taxonomy element addresses, behind a small disclosure in its row (it replaces the old inline detail card's list). */
function GroundingClaims({ g, claims }: { g: OpEdGroundingRef; claims?: { text: string; paragraph: number }[] }) {
  if (!g.document_claims || g.document_claims.length === 0) return null;
  return (
    <details className="oped-grounding-claims">
      <summary className="oped-grounding-claims-summary">Claims ({g.document_claims.length})</summary>
      <ul className="oped-grounding-card-claims-list">
        {g.document_claims.map((c, i) => {
          const matchIdx = claims?.findIndex(cl => cl.text === c) ?? -1;
          const claimNum = matchIdx >= 0 ? matchIdx + 1 : null;
          const para = matchIdx >= 0 ? claims![matchIdx].paragraph : null;
          return (
            <li key={i}>
              {claimNum != null && <strong>Claim #{claimNum} · </strong>}
              {c}
              {para != null && para > 0 && (
                <span className="oped-claim-para" title={`Paragraph ${para}`} aria-label={`Paragraph ${para}`}>¶{para}</span>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

// ──────────────────────────────────────────────
// Claims section (t/2890) — source claims above taxonomy grounding
// ──────────────────────────────────────────────

function ClaimsSection({ claims }: { claims: { text: string; paragraph: number }[] }) {
  if (claims.length === 0) return null;
  return (
    <details className="oped-claims" open>
      <summary className="oped-claims-summary">Claims ({claims.length})</summary>
      <ol className="oped-claims-list">
        {claims.map((c, i) => (
          <li key={i} className="oped-claim-item">
            {c.text}
            {c.paragraph > 0 && (
              <span
                className="oped-claim-para"
                title={`Paragraph ${c.paragraph}`}
                aria-label={`Paragraph ${c.paragraph}`}
              >
                ¶{c.paragraph}
              </span>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

// ──────────────────────────────────────────────
// Grounding section (collapsible table + inline expand)
// ──────────────────────────────────────────────

/** How many used elements Why shows before the "Other (N)" expander (t/173). */
export const WHY_TOP = 4;

/** Highest `relevance` first; stable, and a non-numeric score sorts last (t/173). */
export function sortByRelevance(refs: OpEdGroundingRef[]): OpEdGroundingRef[] {
  const score = (g: OpEdGroundingRef) => { const n = parseFloat(g.relevance); return Number.isFinite(n) ? n : -Infinity; };
  return refs.map((g, i) => ({ g, i })).sort((a, b) => score(b.g) - score(a.g) || a.i - b.i).map(x => x.g);
}

function GroundingSection({ grounding, claims }: { grounding: OpEdGroundingRef[]; claims?: { text: string; paragraph: number }[] }) {
  const [popup, setPopup] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const closePopup = useCallback(() => setPopup(null), []);
  const [showUnused, setShowUnused] = useState(false);
  const [showOther, setShowOther] = useState(false);

  if (grounding.length === 0) {
    return <p className="oped-voice-only">Written from voice alone (no taxonomy grounding).</p>;
  }

  // t/2703: elements the AI judged 'not directly used' are noise by default — partition
  // them out and reveal on demand via the toggle below.
  // t/173: the used rows show the top WHY_TOP by `relevance` (the retrieval score, highest first;
  // stored grounding is ordered by BDI category, not one ranking — t/170#5), the rest behind a
  // collapsed "Other (N)".
  const used = sortByRelevance(grounding.filter(g => g.how_reflected !== 'not directly used'));
  const unused = grounding.filter(g => g.how_reflected === 'not directly used');
  const top = used.slice(0, WHY_TOP);
  const other = used.slice(WHY_TOP);
  const visible = [...top, ...(showOther ? other : []), ...(showUnused ? unused : [])];

  // Only a visible row keeps its popup: hiding the unused set closes any popup it owned.
  const openRef = visible.find(g => g.node_id === popup?.id) ?? null;

  return (
    <details className="oped-grounding" open>
      <summary className="oped-grounding-summary">Why ({grounding.length} element{grounding.length !== 1 ? 's' : ''})</summary>
      <div className="oped-grounding-table-wrap">
        <table className="oped-grounding-table">
          <caption className="sr-only">Why this op-ed says what it says — taxonomy elements it draws on</caption>
          <thead>
            <tr>
              <th scope="col">Element</th>
              <th scope="col">Reflected in the op-ed</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(g => {
              const isOpen = g.node_id === popup?.id;
              return (
                <tr key={g.node_id} className={isOpen ? 'oped-grounding-row-active' : ''}>
                  <td>
                    {g.node_id
                      ? <GroundingTrigger g={g} open={isOpen} onToggle={el => setPopup(isOpen ? null : { id: g.node_id, anchor: el })} />
                      : (g.label || '—')}
                  </td>
                  <td>
                    {g.how_reflected || '(not reported)'}
                    <GroundingClaims g={g} claims={claims} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {other.length > 0 && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-expanded={showOther}
          onClick={() => setShowOther(v => !v)}
        >
          {showOther ? `Hide other (${other.length})` : `Other (${other.length})`}
        </button>
      )}
      {unused.length > 0 && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          aria-expanded={showUnused}
          onClick={() => setShowUnused(v => !v)}
        >
          {showUnused ? 'Hide' : 'Show'} {unused.length} unused element{unused.length !== 1 ? 's' : ''}
        </button>
      )}
      {openRef && popup && <WhyNodePopover nodeId={openRef.node_id} anchor={popup.anchor} onClose={closePopup} />}
    </details>
  );
}

// ──────────────────────────────────────────────
// One article (a single voice)
// ──────────────────────────────────────────────

function OpEdArticle({ member, outlet }: { member: OpEdMember; outlet?: string }) {
  const meta = topicPovMeta(useTopic(), member.pov);
  const metaLine = [meta.label.toUpperCase(), outlet || null, `${member.wordCount} words`]
    .filter(Boolean).join(' · ');

  return (
    <article className="oped-article">
      {/* Camp-accent strip — label text carries the identity, never color alone */}
      <div
        className="oped-article-strip"
        // eslint-disable-next-line local/no-inline-style -- dynamic: camp accent color from POV_META cssVar (theme-aware)
        style={{ borderLeftColor: `var(${meta.cssVar})` }}
      >
        {metaLine}
      </div>
      {/* t/3992: a one-wing essay says so, so it never reads as the whole camp's position (TL t/3960#3). */}
      {member.tag && (
        <p className="oped-tag-scope" role="note">
          {opedTagScopeText(meta.label, tagLabelFor(member.tag.pov, member.tag.tag, registryOrNull()), member.tag)}
        </p>
      )}

      {member.status !== 'complete' ? (
        <div className="oped-article-notice" role="status">
          This voice {member.status === 'failed' ? 'failed to generate' : 'was cancelled'} — no essay is available for it.
        </div>
      ) : (
        <>
          <h1 className="oped-article-headline">{member.headline}</h1>
          {member.subtitle && <p className="oped-article-subtitle">{member.subtitle}</p>}
          {member.byline && <p className="oped-byline">{member.byline}</p>}
          {member.disclosure && <p className="oped-disclosure" role="note">{member.disclosure}</p>}
          <div className="oped-reader-body">
            <Markdown remarkPlugins={[remarkGfm]}>{member.body}</Markdown>
          </div>
          {member.claims && member.claims.length > 0 && <ClaimsSection claims={member.claims} />}
          <GroundingSection grounding={member.grounding} claims={member.claims} />
          <OpEdHowPanel stages={member.stages} />

          {member.rhetorical_meta && (
            <section className="oped-rhetorical-meta" aria-label="What this op-ed did">
              <h2 className="oped-rhetorical-meta-heading">What this op-ed did</h2>
              <p>{member.rhetorical_meta}</p>
            </section>
          )}
        </>
      )}
    </article>
  );
}

// ──────────────────────────────────────────────
// Reader (tab strip for multi-voice sets)
// ──────────────────────────────────────────────

export function OpEdReader({
  set, initialPov, onPovChange,
}: {
  set: OpEdSet;
  /** t/3486: camp tab a deep link asked to open on — seeds the initial active tab. */
  initialPov?: string;
  /** t/3486: fires whenever the active camp tab changes, so the URL can track it. */
  onPovChange?: (pov: string) => void;
}) {
  const members = set.opeds;
  const [activeIdx, setActiveIdxState] = useState(() => {
    const idx = initialPov ? members.findIndex(m => m.pov === initialPov) : -1;
    return idx >= 0 ? idx : 0;
  });
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const topic = useTopic();

  const active = members[Math.min(activeIdx, members.length - 1)];

  const setActiveIdx = useCallback((idx: number) => {
    setActiveIdxState(idx);
    onPovChange?.(members[idx].pov);
  }, [members, onPovChange]);

  // Design review (p/29#204, t/4715#2 fix 3): the page used to scroll, so switching tabs
  // naturally started the new article at the top. Now .oped-reader-shell is the scroll
  // container (t/4715) and doesn't reset on its own, so the new article could open mid-scroll.
  useEffect(() => {
    rootRef.current?.closest('.oped-reader-shell')?.scrollTo({ top: 0 });
  }, [activeIdx]);

  const onTabKeyDown = useCallback((e: React.KeyboardEvent, idx: number) => {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % members.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + members.length) % members.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = members.length - 1;
    else return;
    e.preventDefault();
    setActiveIdx(next);
    tabRefs.current[next]?.focus();
  }, [members.length, setActiveIdx]);

  if (members.length === 0) {
    return <div className="oped-reader oped-reader-empty">This op-ed set has no voices.</div>;
  }

  // Single-voice set: no tab strip, render the article directly (TL ruling t/2576#3).
  if (members.length === 1) {
    return (
      <div className="oped-reader">
        <OpEdArticle member={members[0]} outlet={set.params.outlet} />
      </div>
    );
  }

  return (
    <div className="oped-reader" ref={rootRef}>
      <div className="oped-tabstrip" role="tablist" aria-label="Op-ed voices">
        {members.map((m, i) => {
          const meta = topicPovMeta(topic, m.pov);
          const isActive = i === activeIdx;
          return (
            <button
              key={`${m.pov}-${i}`}
              ref={el => { tabRefs.current[i] = el; }}
              role="tab"
              id={`oped-tab-${i}`}
              aria-selected={isActive}
              aria-controls="oped-panel"
              tabIndex={isActive ? 0 : -1}
              className={`oped-tab${isActive ? ' oped-tab-active' : ''}`}
              // eslint-disable-next-line local/no-inline-style -- dynamic: active underline uses the camp's theme color
              style={isActive ? { borderBottomColor: `var(${meta.cssVar})`, color: `var(${meta.cssVar})` } : undefined}
              onClick={() => setActiveIdx(i)}
              onKeyDown={e => onTabKeyDown(e, i)}
            >
              {meta.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id="oped-panel" aria-labelledby={`oped-tab-${activeIdx}`}>
        <OpEdArticle member={active} outlet={set.params.outlet} />
      </div>
    </div>
  );
}
