// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3600: "Pick the changes" and "Text that will be saved" on a rewrite card (docs/ux/reflection-review.md). It holds nothing
// itself: the card owns the ticks and the person's text.

import { useState } from 'react';
import type { IdeaChange, IdeaList, IdeaText } from '@lib/debate/ideaChanges';
import { entrySpans } from '@lib/debate/editWeighing';
import { MarkedText } from '../pastEdit/MarkedText';
import { wordDiff } from '../pastEdit/pastEditModel';
import { changeWords, dropsMost, proposedText, type SaveState } from './rewriteModel';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import './RewritePicker.css';

interface Props {
  edit: ReflectionEdit;
  /** The idea as it is now. */
  current: IdeaText;
  state: SaveState;
  ticked: ReadonlySet<string>;
  onTick: (id: string) => void;
  /** t/3662: ticks or clears several rows at once. */
  onTickAll: (ids: string[], on: boolean) => void;
  edited: IdeaText | null;
  onEdit: (text: IdeaText | null) => void;
  disabled: boolean;
}

/** These kinds are read as two texts, not as a few words on a checkbox. */
const PAIRED: ReadonlySet<IdeaChange['kind']> = new Set(['label', 'first_sentence', 'list_replaced']);

/** The title, the first sentence or a whole list: old and new side by side, and what the new one loses. */
function SideBySide({ change }: { change: IdeaChange }) {
  const marked = wordDiff(change.old ?? '', change.new ?? '');
  return (
    <div className="rewrite-pair">
      <div className="rewrite-sides">
        <div><span className="rewrite-meta">Now</span><p><MarkedText parts={marked.before} mark="del" /></p></div>
        <div><span className="rewrite-meta">Proposed</span><p><MarkedText parts={marked.after} mark="ins" /></p></div>
      </div>
      {change.dropped && change.dropped.length > 0 && <p className="rewrite-removed">− Drops: {change.dropped.join('; ')}</p>}
    </div>
  );
}

function Row({ change, ticked, onTick, disabled }: { change: IdeaChange; ticked: boolean; onTick: () => void; disabled: boolean }) {
  const tone = change.kind === 'entry_removed' ? 'rewrite-removed' : change.kind === 'entry_added' ? 'rewrite-added' : '';
  return (
    <div className="rewrite-row">
      <label className={tone}>
        <input type="checkbox" checked={ticked} onChange={onTick} disabled={disabled} />
        {changeWords(change)}
      </label>
      {PAIRED.has(change.kind) && <SideBySide change={change} />}
      {change.kind === 'list_replaced' && <p className="rewrite-meta rewrite-same">These entries can&apos;t be told apart safely, so the list changes as a whole.</p>}
    </div>
  );
}

/** A removal and the addition that may be the same point sit next to each other, with the warning under them. */
function ordered(changes: IdeaChange[]): { change: IdeaChange; maybeSame: boolean }[] {
  const byId = new Map(changes.map(c => [c.id, c]));
  const placed = new Set<string>();
  return changes.flatMap(change => {
    if (placed.has(change.id)) return [];
    const group = [change, ...(change.may_be_same_as ?? []).flatMap(id => byId.get(id) ?? [])].filter(c => !placed.has(c.id));
    group.forEach(c => placed.add(c.id));
    return group.map((c, i) => ({ change: c, maybeSame: group.length > 1 && i === group.length - 1 }));
  });
}

/** t/3662: one box for every row of one list, showing none, some or all. */
function TickAll({ list, ids, ticked, onTickAll, disabled }: { list: IdeaList; ids: string[] } & Pick<Props, 'ticked' | 'onTickAll' | 'disabled'>) {
  const n = ids.filter(id => ticked.has(id)).length;
  const all = n === ids.length;
  return (
    <div className="rewrite-row rewrite-all">
      <label>
        <input type="checkbox" checked={all} ref={el => { if (el) el.indeterminate = n > 0 && !all; }} disabled={disabled}
          aria-label={`Tick all ${list} changes`} onChange={() => onTickAll(ids, !all)} />
        Tick all
      </label>
    </div>
  );
}

function Picks({ changes, ticked, onTick, onTickAll, disabled }: { changes: IdeaChange[] } & Pick<Props, 'ticked' | 'onTick' | 'onTickAll' | 'disabled'>) {
  const rows = (list: IdeaChange[]) => ordered(list).map(({ change, maybeSame }) => (
    <div key={change.id}>
      <Row change={change} ticked={ticked.has(change.id)} onTick={() => onTick(change.id)} disabled={disabled} />
      {maybeSame && <p className="rewrite-meta rewrite-same">These two may be the same point. Ticking only “Add” keeps both.</p>}
    </div>
  ));
  const group = (list: IdeaList) => {
    const inList = changes.filter(c => c.list === list);
    return inList.length > 0 && (
      <fieldset key={list}>
        <legend>{list}</legend>
        {inList.length > 1 && <TickAll list={list} ids={inList.map(c => c.id)} ticked={ticked} onTickAll={onTickAll} disabled={disabled} />}
        {rows(inList)}
      </fieldset>
    );
  };
  return <>{rows(changes.filter(c => !c.list))}{group('Encompasses')}{group('Excludes')}</>;
}

function SavedText({ current, state, edited, onEdit, disabled }: Pick<Props, 'current' | 'state' | 'edited' | 'onEdit' | 'disabled'>) {
  const [editing, setEditing] = useState(false);
  const { text } = state;
  const marked = wordDiff(current.description, text.description);
  const long = (['Encompasses', 'Excludes'] as const)
    .map(list => ({ list, n: entrySpans(text.description, list).length })).filter(l => l.n > 5);
  return (
    <section aria-label="Text that will be saved">
      <h4>Text that will be saved</h4>
      {editing ? (
        <>
          <label className="rewrite-field">Title<input value={text.label} disabled={disabled} onChange={e => onEdit({ ...text, label: e.target.value })} /></label>
          <label className="rewrite-field">Text<textarea rows={5} value={text.description} disabled={disabled} onChange={e => onEdit({ ...text, description: e.target.value })} /></label>
        </>
      ) : (
        <div className="rewrite-saved">
          <strong>{text.label}</strong>
          <p><MarkedText parts={marked.after} mark="ins" /></p>
        </div>
      )}
      {long.map(l => <p key={l.list} className="rewrite-meta">{l.list} now has {l.n} entries.</p>)}
      {edited
        ? (
          <p className="rewrite-meta">
            {state.split.pickable ? 'You edited the text. Reset to pick changes again. ' : ''}
            <button type="button" className="btn rp-btn-sm" disabled={disabled} onClick={() => { onEdit(null); setEditing(false); }}>{state.split.pickable ? 'Reset to ticked changes' : 'Reset to current text'}</button>
          </p>
        )
        : <button type="button" className="btn rp-btn-sm" disabled={disabled} onClick={() => setEditing(true)}>Edit text</button>}
    </section>
  );
}

/** Where changes can't be picked: both texts whole, and taking the proposed one is a step of its own. */
function Whole({ edit, current, state, onEdit, disabled }: Pick<Props, 'edit' | 'current' | 'state' | 'onEdit' | 'disabled'>) {
  const proposed = proposedText(edit);
  const reason = !state.split.pickable && state.split.reason === 'current_form' ? 'current' : 'proposed';
  return (
    <>
      <p className="rewrite-meta">The {reason} text isn&apos;t in the three-line form, so changes can&apos;t be picked one by one.</p>
      <div className="rewrite-sides">
        <div><span className="rewrite-meta">Now</span><strong>{current.label}</strong><p className="rewrite-pre">{current.description}</p></div>
        <div><span className="rewrite-meta">Proposed</span><strong>{proposed.label}</strong><p className="rewrite-pre">{proposed.description}</p></div>
      </div>
      <button type="button" className="btn rp-btn-sm" disabled={disabled} onClick={() => onEdit(proposed)}>Use proposed text</button>
    </>
  );
}

export function RewritePicker(props: Props) {
  const { edit, current, state, ticked, edited, disabled } = props;
  const { split } = state;
  return (
    <div className="rewrite">
      {dropsMost(current, split) && (
        <p className="rewrite-warning" role="note"><b>⚠ The new text drops most of what this idea covers. It stays unless you tick the removal.</b> If this is really a different point, add it as a new item instead.</p>
      )}
      {edit.current_description != null && edit.current_description !== current.description && (
        <p className="rewrite-warning" role="note">This idea changed after the debate. The changes below compare the new text with the idea as it is now.</p>
      )}
      {split.pickable ? (
        <section aria-label="Pick the changes">
          <h4>Pick the changes</h4>
          <p className="rewrite-meta">Nothing changes unless you tick it. <span role="status">{state.taken.length} of {split.changes.length} ticked</span></p>
          <Picks changes={split.changes} ticked={ticked} onTick={props.onTick} onTickAll={props.onTickAll} disabled={disabled || edited !== null} />
        </section>
      ) : <Whole {...props} />}
      <SavedText current={current} state={state} edited={edited} onEdit={props.onEdit} disabled={disabled} />
    </div>
  );
}
