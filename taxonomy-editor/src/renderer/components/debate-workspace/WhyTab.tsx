// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1683 (docs/ux/debate-why-tab.md): the synthesis 'Why' tab. One sub-tab per camp (the Strongest arguments pattern), each listing the taxonomy nodes the camp's own
// statements rely on, grouped Beliefs / Desires / Intentions / Situations, a row opening to the camp's per-statement reasoning, each reference an S link that
// lands on its labelled card.

import { createContext, useCallback, useContext, useId, useRef, useState } from 'react';
import { useKeepTabInView } from './useKeepTabInView';
import { turnLabel } from './glossary/editorLogic';
import { landOnStatement } from './landOnStatement';
import { CampText } from './campText';
import { WhyNodePopover } from './WhyNodePopover';
import { FindContext } from './panelFindContext';
import { whyCampAt, whyLabelKey, whyRefKey, whyRowsWithMatch } from './whyFind';
import { CATEGORY_LABEL, UNKNOWN_NODE_LABEL, groupsOf, type CampWhy, type GroundingNode, type GroundingTier, type WhyState } from './whyGrounding';
import './WhyTab.css';

/** The panel provides the Why state to its tab bar and pane. */
export const WhyContext = createContext<WhyState>({ status: 'hidden' });

/** t/2599 (spec s6): only Contested is drawn; Well-tested and Cited are not (PI-approved). */
const TIER_LABEL: Partial<Record<GroundingTier, string>> = { contested: 'Contested' };
const TIER_CLASS: Partial<Record<GroundingTier, string>> = { contested: 'contested' };

export { groupsOf };

/** One searchable string of the tab; `k` is its key in whyFindTexts. `glossary` marks defined terms (t/1823): on for the reference
 *  text, off for the node label, which sits in the toggle button (spec §5). */
function Hl({ k, text, glossary = false }: { k: string; text: string; glossary?: boolean }) {
  const f = useContext(FindContext);
  return <CampText text={text} glossary={glossary} find={f && f.query ? { query: f.query, offset: f.offsets.get(k) ?? 0, current: f.current } : undefined} />;
}

/** t/2599: the node's title is the link to its card (the Card column is gone). A button never sits inside the toggle, so it is its own button beside it. */
function TitleButton({ node, children }: { node: GroundingNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button ref={ref} type="button" className="glossary-link why-node-title" aria-haspopup="dialog" aria-expanded={open} aria-label={`Open card for ${node.label}`} onClick={() => setOpen(o => !o)}>{children}</button>
      {open && ref.current && <WhyNodePopover nodeId={node.id} anchor={ref.current} onClose={close} />}
    </>
  );
}

function NodeRow({ node, camp, open, onToggle, debateId, showLabels }: {
  node: GroundingNode; camp: { id: string; label: string }; open: boolean; onToggle: () => void; debateId: string; showLabels: boolean;
}) {
  const bodyId = useId();
  const tier = node.tier ? TIER_LABEL[node.tier] : undefined;
  const n = node.refs.length;
  return (
    <li className="why-node" data-open={open || undefined}>
      <div className="why-node-line">
        <button type="button" className="why-node-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <span className="why-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
          <span className="why-node-id">{node.id}</span>
          {showLabels && !node.labelKnown && <span className="why-node-label">{UNKNOWN_NODE_LABEL}</span>}
        </button>
        {showLabels && node.labelKnown && <TitleButton node={node}><span className="why-node-label"><Hl k={whyLabelKey(camp.id, node.id)} text={node.label} /></span></TitleButton>}
        {showLabels && tier && node.tier && <span className={`why-tier why-tier-${TIER_CLASS[node.tier]}`}>{tier}</span>}
        <span className="why-node-count">{n} {n === 1 ? 'reference' : 'references'}</span>
      </div>
      <ul id={bodyId} className="why-refs" hidden={!open} aria-label={`${node.id} in ${camp.label} statements`}>
        {node.refs.map((r, i) => (
          <li key={`${r.entryId}-${i}`} className="why-ref">
            <button type="button" className="glossary-link why-ref-link" aria-label={`Go to statement ${turnLabel(r.index)}`} onClick={() => landOnStatement(debateId, r.entryId)}>{turnLabel(r.index)}</button>
            <span className="why-ref-text"><Hl k={whyRefKey(camp.id, node.id, i)} text={r.relevance} glossary /></span>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** The most nodes a group shows until the reader asks for the rest (§2a; t/2599: 5). */
export const GROUP_SHOWN = 5;
/** The group open when a camp is first shown (t/2599); the others start closed. */
const DEFAULT_OPEN_GROUPS: ReadonlySet<string> = new Set(['beliefs']);

function CampPane({ c, open, onToggle, debateId, showLabels, foundRows, grown, onToggleGroup, openGroups, onToggleOpenGroup }: {
  c: CampWhy; open: ReadonlySet<string>; onToggle: (id: string) => void; debateId: string; showLabels: boolean;
  /** Rows holding a find match: open while the find is active, so each counted match has an element. */
  foundRows: ReadonlySet<string>;
  /** Groups shown in full (the reader pressed Show all N). */
  grown: ReadonlySet<string>; onToggleGroup: (category: string) => void;
  /** t/2599: the subheaders that are open; Beliefs starts open, the others closed. */
  openGroups: ReadonlySet<string>; onToggleOpenGroup: (category: string) => void;
}) {
  const groups = groupsOf(c.nodes);
  const base = useId();
  return (
    <div className="why-camp">
      {groups.map(g => {
        // A find match inside a closed or capped group opens it in full, so a found match is never hidden.
        const heldOpen = g.nodes.some(n => foundRows.has(n.id));
        const groupOpen = openGroups.has(g.category) || heldOpen;
        const capped = g.nodes.length > GROUP_SHOWN;
        const full = !capped || grown.has(g.category) || heldOpen;
        const shown = full ? g.nodes : g.nodes.slice(0, GROUP_SHOWN);
        const bodyId = `${base}-${g.category}`;
        return (
          <section key={g.category} className="why-group" aria-label={`${CATEGORY_LABEL[g.category]}: ${c.camp.label}`}>
            <h4 className="why-group-title">
              <button type="button" className="why-group-toggle" aria-expanded={groupOpen} aria-controls={bodyId} disabled={heldOpen} onClick={() => onToggleOpenGroup(g.category)}>
                <span className="why-caret" aria-hidden="true">{groupOpen ? '▾' : '▸'}</span>
                {CATEGORY_LABEL[g.category]} <span className="why-count">({g.nodes.length})</span>
              </button>
            </h4>
            {groupOpen && (
              <div id={bodyId}>
                <ul className="why-nodes">
                  {shown.map(node => <NodeRow key={node.id} node={node} camp={c.camp} open={open.has(node.id) || foundRows.has(node.id)} onToggle={() => onToggle(node.id)} debateId={debateId} showLabels={showLabels} />)}
                </ul>
                {capped && <button type="button" className="btn btn-ghost syn-inline why-more" aria-expanded={full} disabled={heldOpen} onClick={() => onToggleGroup(g.category)}>{full ? 'Show fewer' : `Show all ${g.nodes.length}`}</button>}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function CampTabs({ camps, selected, baseId, onSelect }: { camps: CampWhy[]; selected: string; baseId: string; onSelect: (id: string) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  useKeepTabInView(baseId, { camp: { id: selected } });
  const onKey = (e: React.KeyboardEvent, idx: number) => {
    const n = camps.length;
    const next = e.key === 'ArrowRight' ? (idx + 1) % n : e.key === 'ArrowLeft' ? (idx - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    onSelect(camps[next].camp.id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label="Why by camp" className="debate-mode-group syn-arg-tabs why-camp-tabs">
      {camps.map((c, i) => {
        const on = c.camp.id === selected;
        return (
          <button key={c.camp.id} ref={el => { refs.current[i] = el; }} type="button" role="tab" id={`${baseId}-tab-${c.camp.id}`} aria-selected={on}
            aria-controls={`${baseId}-panel`} tabIndex={on ? 0 : -1} className={`debate-mode-seg syn-arg-tab why-camp-tab${on ? ' debate-mode-seg-active' : ''}`}
            data-camp={c.camp.id} onClick={() => onSelect(c.camp.id)} onKeyDown={e => onKey(e, i)}>
            <span className={`syn-camp-dot why-dot why-dot-${c.camp.id}`} aria-hidden="true" />{c.camp.label} ({c.nodes.length})
          </button>
        );
      })}
    </div>
  );
}

const INTRO = "What each camp's case is grounded in: the taxonomy nodes its statements rely on. A Contested badge marks a node that earlier debates challenged or that was revised after one. A node that has been challenged often and held up carries no badge here.";

export function WhyTab({ id, debateId }: { id: string; debateId: string }) {
  const why = useContext(WhyContext);
  const baseId = useId();
  const [picked, setPicked] = useState<string | null>(null);
  // Open rows are kept per camp, so switching sub-tab and back leaves them as they were.
  const [openByCamp, setOpenByCamp] = useState<Record<string, ReadonlySet<string>>>({});
  // Groups shown in full are kept per camp, like the open rows.
  const [grownByCamp, setGrownByCamp] = useState<Record<string, ReadonlySet<string>>>({});
  // Open subheaders per camp (t/2599); a camp not in the map has the default (Beliefs open).
  const [openGroupsByCamp, setOpenGroupsByCamp] = useState<Record<string, ReadonlySet<string>>>({});
  const find = useContext(FindContext);
  // A match in another camp selects that camp (adjusted while rendering, so the match has an element in the same commit); the reader can still pick another.
  const findKey = find?.query ? `${find.query}|${find.current}|${why.status}` : null;
  const [seenFind, setSeenFind] = useState<string | null>(null);
  if (findKey !== seenFind) {
    setSeenFind(findKey);
    const camp = find?.query ? whyCampAt(why, find.query, find.current, find.offsets) : null;
    if (camp) setPicked(camp);
  }
  const body = (() => {
    if (why.status === 'loading') return <p className="why-note" role="status">Loading what each camp&rsquo;s case is grounded in…</p>;
    if (why.status !== 'ready' || why.camps.length === 0) return null;
    const selected = why.camps.find(c => c.camp.id === picked) ?? why.camps[0];
    const foundRows = find?.query ? whyRowsWithMatch(why, find.query, selected.camp.id) : new Set<string>();
    const open = openByCamp[selected.camp.id] ?? new Set<string>();
    const setOpen = (next: ReadonlySet<string>) => setOpenByCamp(prev => ({ ...prev, [selected.camp.id]: next }));
    const grown = grownByCamp[selected.camp.id] ?? new Set<string>();
    const setGrown = (next: ReadonlySet<string>) => setGrownByCamp(prev => ({ ...prev, [selected.camp.id]: next }));
    const toggleGroup = (cat: string) => { const next = new Set(grown); if (next.has(cat)) next.delete(cat); else next.add(cat); setGrown(next); };
    const openGroups = openGroupsByCamp[selected.camp.id] ?? DEFAULT_OPEN_GROUPS;
    const toggleOpenGroup = (cat: string) => { const next = new Set(openGroups); if (next.has(cat)) next.delete(cat); else next.add(cat); setOpenGroupsByCamp(prev => ({ ...prev, [selected.camp.id]: next })); };
    const toggle = (nid: string) => { const next = new Set(open); if (next.has(nid)) next.delete(nid); else next.add(nid); setOpen(next); };
    return (
      <>
        <CampTabs camps={why.camps} selected={selected.camp.id} baseId={baseId} onSelect={setPicked} />
        <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${selected.camp.id}`}>
          <CampPane c={selected} open={open} onToggle={toggle} debateId={debateId} showLabels={why.taxonomyLoaded} foundRows={foundRows} grown={grown} onToggleGroup={toggleGroup} openGroups={openGroups} onToggleOpenGroup={toggleOpenGroup} />
        </div>
      </>
    );
  })();
  return (
    <section aria-labelledby={id} className="why-tab">
      <h3 id={id} className="syn-h rs-inner-heading">Why</h3>
      <p className="why-intro">{INTRO}</p>
      {body}
    </section>
  );
}
