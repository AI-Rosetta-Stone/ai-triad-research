// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3600: the parts of a reflection card that belong to picking changes (words in docs/ux/reflection-review.md).

import { useContext, useState, type ReactNode } from 'react';
import type { IdeaText } from '@lib/debate/ideaChanges';
import type { PovNode } from '@lib/debate/taxonomyTypes';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import { allNodesById } from '../../../hooks/useTaxonomyStore/superseded';
import type { TabId } from '../../../types/taxonomy';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { useCampKeyOfNodeId } from '../../shared/campOptions';
import { NewItemForm } from './NewItemForm';
import { RewritePicker } from './RewritePicker';
import { changeWords, dropsMost, factsLine, isRewrite, proposedText, saveState, type SaveState } from './rewriteModel';
import { NearCopiesContext } from './useNearCopies';

export interface Rewrite {
  /** Null when this card is not a change to an idea that still exists. */
  save: SaveState | null;
  current: IdeaText | null;
  applied: SaveState | null;
  ticked: ReadonlySet<string>;
  tick: (id: string) => void;
  tickAll: (ids: string[], on: boolean) => void;
  edited: IdeaText | null;
  setEdited: (text: IdeaText | null) => void;
  /** Ticked changes the idea no longer offers, because it changed since they were ticked. */
  stale: number;
  /** What the card's apply button needs; undefined on any other card. */
  actions: { save: SaveState; onSend: () => void; onApplied: () => void; options: { leftOut?: string[] } } | undefined;
  checked: (plain: string) => string;
  /** t/3554: saving the rewrite as its own item instead. */
  newItem: NewItem;
}

export interface NewItem {
  /** Only a rewrite that drops most of the idea offers it. */
  offered: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Opens the form holding `text`, unless the person has already typed in it (t/3924). */
  openWith: (text: IdeaText) => void;
  /** What the form holds: what was typed there, else what it was opened with, else the person's edited text, else the proposed text. */
  text: IdeaText;
  setText: (text: IdeaText) => void;
  /** The form has been closed again, so focus belongs on the button that opened it. */
  returned: boolean;
  added: { id: string; label: string } | null;
  setAdded: (added: { id: string; label: string }) => void;
}

/** Kept by the card, so closing the form loses nothing. */
function useNewItem(edit: ReflectionEdit, current: IdeaText | null, save: SaveState | null, edited: IdeaText | null): NewItem {
  const [open, setOpenState] = useState(false);
  const [returned, setReturned] = useState(false);
  const setOpen = (next: boolean) => { setReturned(!next); setOpenState(next); };
  const [typed, setText] = useState<IdeaText | null>(null);
  const [filled, setFilled] = useState<IdeaText | null>(null);
  const openWith = (text: IdeaText) => { setFilled(text); setOpen(true); };
  const [added, setAdded] = useState<{ id: string; label: string } | null>(null);
  const offered = !!save && !!current && dropsMost(current, save.split);
  return { offered, open, setOpen, openWith, returned, text: typed ?? filled ?? edited ?? proposedText(edit), setText, added, setAdded };
}

/** The ticks and the person's own text for one rewrite, and what they would save. */
export function useRewrite(edit: ReflectionEdit, node: PovNode | null): Rewrite {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [edited, setEdited] = useState<IdeaText | null>(null);
  const [applied, setApplied] = useState<SaveState | null>(null);
  const [sent, setSent] = useState<{ save: SaveState; current: IdeaText } | null>(null);
  const live = node ? { label: node.label, description: node.description } : null;
  // t/3618: our own write changes the idea while the edit is still pending (and leaves it so if the save then fails). The card
  // keeps comparing with the idea as it was before that write, rather than reading it as a change made elsewhere. Only that
  // baseline is kept: the ticks and the person's text stay live, so a retry sends what the card now shows.
  const ours = sent && live && live.label === sent.save.text.label && live.description === sent.save.text.description ? sent : null;
  const current = ours ? ours.current : live;
  const save = isRewrite(edit) && current ? saveState(current, proposedText(edit), ticked, edited) : null;
  const offered = new Set(save?.split.changes.map(c => c.id));
  const stale = save ? [...ticked].filter(id => !offered.has(id)).length : 0;
  // A new tick drops the ones that no longer apply, which ends the notice.
  const tick = (id: string) => setTicked(before => {
    const next = new Set([...before].filter(t => offered.has(t)));
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const tickAll = (ids: string[], on: boolean) => setTicked(before => {
    const next = new Set([...before].filter(t => offered.has(t)));
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });
  /** The description the compliance check reads: the one that would be saved. */
  const checked = (plain: string): string => (save ? save.text.description : plain);
  // History records each change not taken, in the words of its checkbox.
  const options = save && save.leftOut.length > 0 ? { leftOut: save.leftOut.map(changeWords) } : {};
  const onSend = () => { if (save && current) setSent({ save, current }); };
  const actions = save ? { save, onSend, onApplied: () => setApplied(save), options } : undefined;
  const newItem = useNewItem(edit, current, save, edited);
  return { save, current, applied, ticked, tick, tickAll, edited, setEdited, stale, actions, checked, newItem };
}

/** A rewrite shows the idea's current title and how it has fared in debates; any other card shows `children`. */
export function CardHeading({ rewrite, node, children }: { rewrite: Rewrite; node: PovNode | null; children: ReactNode }) {
  if (!rewrite.save || !node) return <>{children}</>;
  return (
    <>
      <div className="rp-proposal-label">{node.label}</div>
      <p className="rewrite-meta">{factsLine(node, new Date())}</p>
    </>
  );
}

/** What an applied rewrite took, and what it left. */
function AppliedChanges({ applied }: { applied: SaveState | null }) {
  if (!applied) return null;
  if (applied.taken.length === 0) return <p className="rewrite-meta" role="status">Applied your edited text.</p>;
  const total = applied.taken.length + applied.leftOut.length;
  return (
    <div className="rewrite-meta" role="status">
      <p>Applied {applied.taken.length} of {total} changes.</p>
      {applied.leftOut.length > 0 && <>Left out:<ul className="rewrite-left-out">{applied.leftOut.map(c => <li key={c.id}>{changeWords(c)}</li>)}</ul></>}
    </div>
  );
}

/** An existing idea by title and id, opening it when pressed. */
function ItemLink({ id }: { id: string }) {
  const title = useTaxonomyStore(s => allNodesById(s).get(id)?.label);
  const campKeyOf = useCampKeyOfNodeId();
  const navigateToNode = useTaxonomyStore(s => s.navigateToNode);
  const go = () => { const tab = campKeyOf(id); if (tab) navigateToNode(tab as TabId, id); };
  return <button type="button" className="btn rp-btn-sm" onClick={go}>{title ? `${title} (${id})` : id}</button>;
}

/** Offered beside Apply when the rewrite drops most of the idea; opening it saves nothing. */
export function AddInsteadButton({ newItem }: { newItem: NewItem | undefined }) {
  if (!newItem?.offered) return null;
  return <button type="button" className="btn rp-btn-sm" autoFocus={newItem.returned} onClick={() => newItem.setOpen(true)}>Add as a new item instead</button>;
}

/** The card's toggle and actions give way to the new-item form's own. */
export function Unless({ when, children }: { when: boolean; children: ReactNode }) {
  return when ? null : <>{children}</>;
}

interface BlockProps { edit: ReflectionEdit; rewrite: Rewrite; disabled: boolean; pover: string; editIndex: number }

function NewItemBlock({ edit, rewrite, pover, editIndex }: Omit<BlockProps, 'disabled'>) {
  const addAsNewItem = useDebateStore(s => s.applyReflectionEditAsNewItem);
  const dismiss = useDebateStore(s => s.dismissReflectionEdit);
  const parentLabel = useTaxonomyStore(s => {
    const nodes = allNodesById(s);
    const parent = nodes.get(edit.node_id ?? '')?.parent_id;
    return parent ? nodes.get(parent)?.label : undefined;
  });
  const { current, newItem } = rewrite;
  if (!current) return null;
  return (
    <NewItemForm currentLabel={current.label} parentLabel={parentLabel} proposed={proposedText(edit)} text={newItem.text} onText={newItem.setText}
      prefix={(edit.node_id ?? '').split('-', 1)[0]} onAdd={(text, overrides) => addAsNewItem(pover, editIndex, text, overrides)}
      onAdded={(id, label) => { newItem.setAdded({ id, label }); newItem.setOpen(false); }}
      onBack={() => newItem.setOpen(false)} onDismiss={() => dismiss(pover, editIndex)} renderCopy={id => <ItemLink id={id} />} />
  );
}

/** The picker or the new-item form while the edit is pending; afterwards, what was done. */
export function RewriteBlock({ edit, rewrite, disabled, pover, editIndex }: BlockProps) {
  const { save, current, newItem } = rewrite;
  // The saved decision keeps the id, so the closed card still says it after a reload.
  const addedId = newItem.added?.id ?? edit.decision?.newNodeId;
  if (addedId) {
    return <p className="rewrite-meta" role="status">Added as a new item: <ItemLink id={addedId} />. “{current?.label ?? edit.current_label}” is unchanged.</p>;
  }
  if (newItem.open && edit.status === 'pending') return <NewItemBlock edit={edit} rewrite={rewrite} pover={pover} editIndex={editIndex} />;
  return (
    <>
      {edit.status === 'pending' && rewrite.stale > 0 && (
        <p className="rewrite-warning" role="status">
          This idea was changed elsewhere, so {rewrite.stale} of your ticks no longer {rewrite.stale === 1 ? 'applies' : 'apply'}. Check your ticks.
        </p>
      )}
      {save && current && edit.status === 'pending' && (
        <RewritePicker edit={edit} current={current} state={save} ticked={rewrite.ticked} onTick={rewrite.tick} onTickAll={rewrite.tickAll}
          edited={rewrite.edited} onEdit={rewrite.setEdited} disabled={disabled} />
      )}
      <AppliedChanges applied={rewrite.applied} />
    </>
  );
}

/** The existing item a new one nearly repeats, or null. */
export const useNearCopy = (key: string): string | null => useContext(NearCopiesContext)[key]?.near ?? null;

function NearCopyNote({ id }: { id: string | null }) {
  if (!id) return null;
  return (
    <p className="rp-change-mismatch rewrite-near" role="note">
      Very close to an existing item: <ItemLink id={id} />
    </p>
  );
}

/** Shown only when there is something to add, or while adding. */
export function AddNewItemsButton({ count, running, onClick }: { count: number; running: boolean; onClick: () => void }) {
  if (count === 0 && !running) return null;
  return (
    <button className="btn btn-primary rp-btn-sm" onClick={onClick} disabled={running}>
      {running ? 'Adding…' : `Add new items (${count})`}
    </button>
  );
}

/** Says why bulk adding is missing when the near-copy check could not run. */
export function CopyCheckNote({ failed }: { failed: boolean }) {
  if (!failed) return null;
  return <p className="rp-order-note" role="status">The new items couldn&apos;t be checked against existing ones, so add them one by one on their cards.</p>;
}

/** A retirement says so, and a near-copy names the item it repeats. */
export function CardNotes({ editType, nearCopy }: { editType: string; nearCopy: string | null }) {
  return (
    <>
      {editType === 'deprecate' && <p className="rewrite-meta">The whole item is retired.</p>}
      <NearCopyNote id={nearCopy} />
    </>
  );
}
