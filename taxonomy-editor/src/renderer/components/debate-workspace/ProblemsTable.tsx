// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3798 (spec 4.2, mock-up 2-table): the same problems as a table to hand on. It leads with who is not represented and which parts were not debated.
// "Who might raise it" and "Kind" are the model's reading, editable; Priority and Owner are the author's and start blank. A column nothing has filled is left out.

import { useState } from 'react';
import type { DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { NOTES_HEADER, NOTES_LINE, noteRowsOf, onlyViewpointsLine, groupedRows, untestedLinesOf, type ProblemEntry, type TableGrouping } from './draftProblemsModel';

export type ProblemFields = Partial<Pick<DraftProblem, 'who' | 'kind' | 'priority' | 'owner'>>;
type OnFields = (partId: string, problemId: string, fields: ProblemFields) => void;

const PRIORITIES = ['High', 'Medium', 'Low'];

/** Text that becomes an input when pressed: Enter or leaving saves, Escape keeps what was there. */
function Editable({ value, empty, label, onSave }: { value: string; empty: string; label: string; onSave?: (next: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (!onSave) return <span>{value}</span>;
  if (draft === null) return <button type="button" className="dp-cell-edit" aria-label={`${label}: ${value || 'none'}. Change`} onClick={() => setDraft(value)}>{value || empty}</button>;
  const save = () => { if (draft.trim() !== value) onSave(draft.trim()); setDraft(null); };
  return (
    <input className="dp-cell-input" aria-label={label} autoFocus value={draft} onChange={e => setDraft(e.target.value)} onBlur={save}
      onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setDraft(null); }} />
  );
}

function AnswerCell({ problem }: { problem: DraftProblem }) {
  const a = problem.answer;
  if (!a) return <span className="dp-muted">Not answered yet</span>;
  const fix = problem.fixes.find(f => f.id === a.fix_id)?.text;
  const note = a.kind === 'changed' ? fix ?? a.text : problem.reply_draft && `Does not answer: ${problem.reply_draft.does_not_answer}`;
  return <><span className="dp-chip">{a.kind === 'changed' ? 'Change the text' : 'Reply prepared'}</span>{note && <span className="dp-cell-note">{note}</span>}</>;
}

function Row({ entry, columns, onFields, onOpen }: { entry: ProblemEntry; columns: { who: boolean; kind: boolean }; onFields?: OnFields; onOpen: () => void }) {
  const { problem, part } = entry;
  const save = onFields && ((fields: ProblemFields) => onFields(part.id, problem.id, fields));
  const reading = (key: 'who' | 'kind', label: string) => (
    <td data-label={label}><Editable value={problem[key]?.text ?? ''} empty="Add" label={label} onSave={save && (text => save({ [key]: { text, edited: true } }))} /></td>
  );
  return (
    <tr>
      <td data-label="Part">{entry.partNumber}</td>
      <td data-label="Problem">
        <button type="button" className="dp-link" onClick={onOpen}>{problem.title}</button>
        <span className="dp-cell-note">"{problem.quote}"</span>
        {problem.from_wording && <span className="dp-chip">Found in the wording</span>}
      </td>
      {columns.who && reading('who', 'Who might raise it')}
      {columns.kind && reading('kind', 'Kind')}
      <td data-label="Answer chosen"><AnswerCell problem={problem} /></td>
      <td data-label="Priority">
        <select aria-label={`Priority: ${problem.title}`} value={problem.priority ?? ''} disabled={!save} onChange={e => save?.({ priority: e.target.value || undefined })}>
          <option value="">Set</option>
          {PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
      </td>
      <td data-label="Owner"><Editable value={problem.owner ?? ''} empty="Add" label={`Owner: ${problem.title}`} onSave={save && (owner => save({ owner: owner || undefined }))} /></td>
    </tr>
  );
}

/** The wording gaps, folded, after the problems: no priority or owner, they are not objections. */
function NotesTable({ rows }: { rows: string[][] }) {
  if (rows.length === 0) return null;
  return (
    <details className="dp-table-notes">
      <summary>Drafting notes ({rows.length})</summary>
      <p className="dp-note">{NOTES_LINE}</p>
      <div className="dp-table-scroll">
        <table className="dp-table">
          <thead><tr>{NOTES_HEADER.map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}>{r.map((cell, j) => <td key={j} data-label={NOTES_HEADER[j]}>{cell}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </details>
  );
}

export function ProblemsTable({ draft, open, campLabel, viewpoints, onFields, onOpen }: { viewpoints: readonly string[]; draft: DraftTest; open: readonly ProblemEntry[]; campLabel: (id: string) => string; onFields?: OnFields; onOpen: (entry: ProblemEntry) => void }) {
  const [by, setBy] = useState<TableGrouping>('part');
  const columns = { who: open.some(e => e.problem.who), kind: open.some(e => e.problem.kind) };
  const lead = untestedLinesOf(draft);
  const only = lead.notRepresented ? '' : onlyViewpointsLine(viewpoints);
  const groupings: [TableGrouping, string, boolean][] = [['part', 'Part of the text', true], ['kind', 'Kind', columns.kind], ['who', 'Who might raise it', columns.who]];
  return (
    <>
      {(lead.notRepresented || only || lead.notDebated) && (
        <div className="dp-lead">
          {lead.notRepresented && <p><strong>Not represented in this debate:</strong> {lead.notRepresented}</p>}
          {only && <p>{only}</p>}
          {lead.notDebated && <p><strong>Not debated yet:</strong> {lead.notDebated}</p>}
        </div>
      )}
      {(columns.who || columns.kind) && (
        <div className="dp-grouping" role="group" aria-label="Group by">
          <span>Group by</span>
          {groupings.filter(([, , shown]) => shown).map(([key, label]) => <button key={key} type="button" aria-pressed={by === key} onClick={() => setBy(key)}>{label}</button>)}
        </div>
      )}
      <div className="dp-table-scroll">
        <table className="dp-table">
          <thead>
            <tr>
              <th>Part</th><th>Problem</th>
              {columns.who && <th>Who might raise it<br />(AI's reading)</th>}
              {columns.kind && <th>Kind<br />(AI's reading)</th>}
              <th>Answer chosen</th><th>Priority</th><th>Owner</th>
            </tr>
          </thead>
          <tbody>
            {groupedRows(open, by).map(e => <Row key={`${e.part.id}/${e.problem.id}`} entry={e} columns={columns} onFields={onFields} onOpen={() => onOpen(e)} />)}
          </tbody>
        </table>
      </div>
      <p className="dp-note">{(columns.who || columns.kind) && "Press an AI's reading to change it before you export. "}Priority and Owner are yours; the app does not fill them in.</p>
      <NotesTable rows={noteRowsOf(draft, campLabel)} />
    </>
  );
}
