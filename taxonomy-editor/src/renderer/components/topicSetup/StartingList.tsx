// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 4: the starting points by perspective and category. J and K move, A accepts, E edits, R rejects. There is no bulk accept.

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { scrollWithin } from '../../utils/scrollWithin';
import { SITUATIONS, STATE_WORDS, type Choice, type Point, type PointGroup } from './startingPoints';

type Decide = (key: string, choice: Choice | null) => void;

const ACTIONS: Record<string, (item: HTMLElement, decide: Decide) => void> = {
  a: (item, decide) => decide(item.dataset.point!, { approve: true }),
  r: (item, decide) => decide(item.dataset.point!, { approve: false }),
  e: item => item.querySelector<HTMLButtonElement>('[data-edit]')?.click(),
};

/** J and K: the next and the previous item. */
function move(list: HTMLElement, item: HTMLElement | null, step: number): void {
  const all = [...list.querySelectorAll<HTMLElement>('[data-point]')];
  const next = all[Math.max(0, Math.min(all.length - 1, (item ? all.indexOf(item) : -1) + step))];
  next?.focus({ preventScroll: true });
  scrollWithin(next, { block: 'nearest' });
}

/** J and K move the focus through the items; the other keys act on the focused one. Typing in the edit field is left alone. */
export function onListKey(e: KeyboardEvent<HTMLElement>, decide: Decide): void {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest('input, textarea, select')) return;
  const item = (e.target as HTMLElement).closest<HTMLElement>('[data-point]');
  const key = e.key.toLowerCase();
  if (key === 'j' || key === 'k') { e.preventDefault(); move(e.currentTarget, item, key === 'j' ? 1 : -1); return; }
  const act = ACTIONS[key];
  if (!act || !item || item.dataset.applied === 'true') return;
  e.preventDefault();
  act(item, decide);
}

const rows = (list: HTMLElement | null) => [...list?.querySelectorAll<HTMLElement>('[data-point]') ?? []];

/** A decision can take its row, or the button pressed, off the screen. The focus then goes to that row, else the next one shown,
 *  else the one before, so the keys keep working. */
function keepPlace(list: HTMLElement | null, from: { key: string; order: string[] }): void {
  if (!list || list.contains(document.activeElement)) return;
  const shown = new Map(rows(list).map(row => [row.dataset.point!, row]));
  const at = from.order.indexOf(from.key);
  const key = [...from.order.slice(at), ...from.order.slice(0, at).reverse()].find(k => shown.has(k));
  const next = key === undefined ? undefined : shown.get(key);
  next?.focus({ preventScroll: true });
  scrollWithin(next, { block: 'nearest' });
}

function Item({ point, campName, busy, decide, refused }: { point: Point; campName: (key: string) => string; busy: boolean; decide: Decide; refused: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const keep = () => { if (editing?.trim()) decide(point.key, { approve: true, label: editing.trim() }); setEditing(null); };
  return (
    <li className={`topic-point topic-point--${point.state}${refused ? ' topic-point--refused' : ''}`} tabIndex={0} data-point={point.key} data-applied={point.applied}>
      <div className="topic-point-head">
        <strong>{point.label}</strong>
        <span className="topic-point-state">{STATE_WORDS[point.state]}{point.applied ? ', applied' : ''}{refused ? ', not applied' : ''}</span>
      </div>
      <p>{point.description}</p>
      {point.interpretations.map(([camp, text]) => <p key={camp} className="topic-point-reading"><strong>{campName(camp)}:</strong> {text}</p>)}
      {editing !== null ? (
        <form className="topic-point-edit" onSubmit={e => { e.preventDefault(); keep(); }}>
          <input aria-label={`Title of ${point.label}`} value={editing} maxLength={200} autoFocus onChange={e => setEditing(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setEditing(null); }} />
          <button type="submit" className="btn" disabled={!editing.trim()}>Keep the edit</button>
          <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
        </form>
      ) : !point.applied && (
        <div className="topic-point-actions">
          <button type="button" className="btn" disabled={busy} aria-pressed={point.state === 'accepted'} onClick={() => decide(point.key, { approve: true })}>Accept</button>
          <button type="button" className="btn" disabled={busy} data-edit onClick={() => setEditing(point.label)}>Edit title</button>
          <button type="button" className="btn" disabled={busy} aria-pressed={point.state === 'rejected'} onClick={() => decide(point.key, { approve: false })}>Reject</button>
        </div>
      )}
    </li>
  );
}

function Group({ group, shown, campName, busy, decide, refused }: { group: PointGroup; shown: Point[]; campName: (key: string) => string; busy: boolean; decide: Decide; refused: ReadonlySet<string> }) {
  const [asking, setAsking] = useState(false);
  const undecided = group.points.filter(p => p.state === 'undecided');
  const title = group.pov === SITUATIONS ? 'Situations' : `${campName(group.pov)}: ${group.category}`;
  return (
    <details className="topic-point-group" open>
      <summary>{title} <span className="topic-status-note">{group.points.length - undecided.length} of {group.points.length} decided</span></summary>
      <ul>{shown.map(point => <Item key={point.key} point={point} campName={campName} busy={busy} decide={decide} refused={refused.has(point.key)} />)}</ul>
      {undecided.length > 0 && (asking ? (
        <p role="alert" className="topic-point-confirm">
          Reject {undecided.length} undecided in {title}?{' '}
          <button type="button" className="btn" onClick={() => { undecided.forEach(p => decide(p.key, { approve: false })); setAsking(false); }}>Reject {undecided.length}</button>
          <button type="button" className="btn" onClick={() => setAsking(false)}>Keep them</button>
        </p>
      ) : <button type="button" className="btn" disabled={busy} onClick={() => setAsking(true)}>Reject the rest of this group</button>)}
    </details>
  );
}

export function StartingList({ groups, visible, campName, busy, decide, refused }: {
  groups: PointGroup[];
  visible: (point: Point) => boolean;
  campName: (key: string) => string;
  busy: boolean;
  decide: Decide;
  /** The points the last apply refused. */
  refused: ReadonlySet<string>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const decidedAt = useRef<{ key: string; order: string[] } | null>(null);
  const decideHere: Decide = (key, choice) => {
    decidedAt.current ??= { key, order: rows(list.current).map(row => row.dataset.point!) };
    decide(key, choice);
  };
  useLayoutEffect(() => {
    if (decidedAt.current) keepPlace(list.current, decidedAt.current);
    decidedAt.current = null;
  });
  const shown = groups.map(group => ({ group, points: group.points.filter(visible) })).filter(g => g.points.length > 0);
  return (
    <div ref={list} className="topic-points" onKeyDown={e => onListKey(e, busy ? () => {} : decideHere)}>
      {shown.length === 0 && <p className="topic-status-note">Nothing matches these filters.</p>}
      {shown.map(({ group, points }) => <Group key={group.id} group={group} shown={points} campName={campName} busy={busy} decide={decideHere} refused={refused} />)}
    </div>
  );
}
