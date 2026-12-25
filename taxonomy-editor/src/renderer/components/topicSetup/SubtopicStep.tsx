// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193 step 2 (docs/ux/new-topic-flow.md 3.4): the tool proposes sub-topics, the person chooses. Nothing is ticked for them.

import { useState } from 'react';
import { api } from '@bridge';
import { useSavedRead } from './useSavedRead';
import type { SetupFlow, StageId } from '@lib/topic/setupSchema';
import { SetupFrame } from './SetupFrame';
import { StepStatusPanel } from './StepStatusPanel';
import { useTopicStep } from './useTopicStep';

export interface SubtopicRow {
  /** Set once saved; sent back so a rename keeps it. */
  id?: string;
  label: string;
  description: string;
  tensions: string[];
  chosen: boolean;
}

/** Fewer than MIN or more than MAX blocks approval; GOOD_MIN to GOOD_MAX is only advice. */
const MIN = 3, MAX = 15, GOOD_MIN = 5, GOOD_MAX = 8;

const toRows = (result: unknown): SubtopicRow[] =>
  ((result as { subtopics?: Partial<SubtopicRow>[] } | undefined)?.subtopics ?? [])
    .map(s => ({ label: s.label ?? '', description: s.description ?? '', tensions: s.tensions ?? [], chosen: false }));

const stored = (flow: SetupFlow | null): SubtopicRow[] =>
  toRows((flow?.stages['2']?.draft as { suggested?: { result?: unknown } } | undefined)?.suggested?.result);

/** Names are how a saved row and a suggestion are matched. */
const addNew = (kept: SubtopicRow[], more: SubtopicRow[]): SubtopicRow[] => {
  const names = new Set(kept.map(r => r.label.toLowerCase()));
  return [...kept, ...more.filter(r => !names.has(r.label.toLowerCase()))];
};

/** The sentence beside the button: why it is blocked, or advice when the number is outside what works well. */
export function subtopicCountNote(chosen: number): { text: string; blocks: boolean } | null {
  if (chosen < MIN) return { text: `Choose at least ${MIN}.`, blocks: true };
  if (chosen > MAX) return { text: `Choose at most ${MAX}.`, blocks: true };
  if (chosen < GOOD_MIN) return { text: `Fewer than ${GOOD_MIN} may leave gaps.`, blocks: false };
  if (chosen > GOOD_MAX) return { text: `More than ${GOOD_MAX} makes the grid hard to read.`, blocks: false };
  return null;
}

function Row({ row, onChange }: { row: SubtopicRow; onChange: (next: SubtopicRow) => void }) {
  return (
    <li className="topic-subtopic">
      <input type="checkbox" aria-label={`Choose ${row.label}`} checked={row.chosen} onChange={e => onChange({ ...row, chosen: e.target.checked })} />
      <div>
        <input aria-label="Sub-topic name" value={row.label} onChange={e => onChange({ ...row, label: e.target.value })} />
        <details>
          <summary>More</summary>
          <textarea aria-label={`Description of ${row.label}`} rows={3} maxLength={1000} value={row.description} onChange={e => onChange({ ...row, description: e.target.value })} />
          {row.tensions.length > 0 && <p className="topic-status-note">Main tension: {row.tensions.join('; ')}</p>}
        </details>
      </div>
    </li>
  );
}

export function SubtopicStep({ flow, onOpenStep, onLeave, onSaved, onOpenSettings }: {
  flow: SetupFlow | null;
  onOpenStep: (stage: StageId) => void;
  onLeave: () => void;
  onSaved: (approved: boolean) => void;
  onOpenSettings: () => void;
}) {
  const [rows, setRows] = useState<SubtopicRow[]>(() => stored(flow));
  const [own, setOwn] = useState('');
  const find = useTopicStep();
  const save = useTopicStep();
  const chosen = rows.filter(r => r.chosen);
  const note = subtopicCountNote(chosen.length);
  const saved = useSavedRead(() => api.readTopicSetupSubtopics(), ({ subtopics }) => {
    setRows(current => addNew(subtopics.subtopics.map(s => ({ id: s.id, label: s.label, description: s.description, tensions: s.tensions, chosen: true })), current));
  });
  const busy = find.running || save.running || saved.loading;

  const suggest = async () => {
    const outcome = await find.run('Find-TopicSubtopic', {});
    if (outcome?.status !== 'Completed') return;
    // What the person chose or added stays; a new suggestion only adds names they do not have.
    setRows(current => addNew(current.filter(r => r.chosen), toRows(outcome.result)));
    onSaved(false);
  };

  const approve = async () => {
    const outcome = await save.run('Set-TopicSubtopic', { Subtopic: chosen.map(({ id, label, description, tensions }) => ({ ...(id ? { id } : {}), label: label.trim(), description, tensions })) });
    if (outcome?.status === 'Completed') onSaved(true);
  };

  const add = () => {
    const label = own.trim();
    if (!label) return;
    setRows(current => [...current, { label, description: '', tensions: [], chosen: true }]);
    setOwn('');
  };

  const actions = { onCancel: find.cancel, onRetry: () => void suggest(), onRaiseBudget: () => onOpenStep('1'), onStop: find.clear, onOpenSettings };

  return (
    <SetupFrame flow={flow} stage="2" purpose="Choose the parts of the issue that documents and debates are sorted into."
      onOpenStep={onOpenStep} onLeave={onLeave}
      primary={{ label: 'Approve and continue', disabled: busy || saved.problem !== null || !!note?.blocks || chosen.some(r => !r.label.trim()), onPress: () => void approve() }}>
      {saved.problem && <p className="topic-status topic-status--error" role="alert">⚠ {saved.problem}</p>}
      <button type="button" className="btn" disabled={busy} onClick={() => void suggest()}>{rows.length === 0 ? 'Suggest sub-topics' : 'Suggest again'}</button>
      <StepStatusPanel running={find.running} progress={find.progress} result={find.result} actions={actions} />
      <StepStatusPanel running={false} progress={{}} result={save.result} actions={{ ...actions, onRetry: () => void approve() }} />
      <p aria-live="polite">{chosen.length} chosen ({GOOD_MIN} to {GOOD_MAX} works well){note && `. ${note.text}`}</p>
      <ul className="topic-subtopics">
        {rows.map((row, i) => <Row key={i} row={row} onChange={next => setRows(current => current.map((r, j) => (j === i ? next : r)))} />)}
      </ul>
      <label className="topic-field">Add your own
        <input value={own} maxLength={200} onChange={e => setOwn(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} />
      </label>
      <button type="button" className="btn" disabled={!own.trim()} onClick={add}>Add</button>
    </SetupFrame>
  );
}
