// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 (docs/ux/new-topic-flow.md 3.4, step 3): one perspective, all text editable; its key and prefix are fixed after step 4.

import { CAMP_SLOTS, ROLE_TAGS, type CampCardValue } from './campDraft';

export function CampCard({ camp, subjectLike, hintId, onChange }: {
  camp: CampCardValue;
  subjectLike: boolean;
  /** The one line under the cards that says why no key texts are suggested. */
  hintId: string;
  onChange: (next: CampCardValue) => void;
}) {
  const name = camp.label || camp.key;
  return (
    <li className={`topic-camp topic-camp--${camp.slot}`}>
      {subjectLike && <p className="topic-status topic-status--warning">⚠ This reads like a subject, not a way of seeing the issue.</p>}
      <label className="topic-field">Name
        <input value={camp.label} maxLength={40} onChange={e => onChange({ ...camp, label: e.target.value })} />
      </label>
      <label className="topic-field">Symbol
        <select aria-label={`Symbol of ${name}`} value={camp.slot} onChange={e => onChange({ ...camp, slot: e.target.value })}>
          {CAMP_SLOTS.map(s => <option key={s.slot} value={s.slot}>{s.symbol} {s.name}</option>)}
        </select>
      </label>
      <p className="topic-tag">{ROLE_TAGS[camp.role] ?? ROLE_TAGS.other}</p>
      <label className="topic-field">Description
        <textarea aria-label={`Description of ${name}`} rows={6} maxLength={600} value={camp.description} onChange={e => onChange({ ...camp, description: e.target.value })} />
      </label>
      <label className="topic-field">Typical voices, one kind of person per line
        <textarea aria-label={`Typical voices of ${name}`} rows={3} value={camp.voices} onChange={e => onChange({ ...camp, voices: e.target.value })} />
      </label>
      <KeyTexts camp={camp} name={name} hintId={hintId} onChange={onChange} />
      <p className="topic-status-note">Key {camp.key} · prefix {camp.prefix} <span className="topic-tag">fixed after step 4</span></p>
    </li>
  );
}

function KeyTexts({ camp, name, hintId, onChange }: { camp: CampCardValue; name: string; hintId: string; onChange: (next: CampCardValue) => void }) {
  const set = (keyTexts: CampCardValue['keyTexts']) => onChange({ ...camp, keyTexts });
  return (
    <fieldset className="topic-key-texts" aria-describedby={hintId}>
      <legend>Key texts</legend>
      {camp.keyTexts.length === 0 && <p className="topic-status-note">None yet</p>}
      {camp.keyTexts.map((text, n) => (
        <div key={n} className="topic-key-text">
          <input aria-label={`Key text ${n + 1} of ${name}`} value={text.title} maxLength={300} onChange={e => set(camp.keyTexts.map((t, j) => (j === n ? { ...t, title: e.target.value } : t)))} />
          <button type="button" className="btn" aria-label={`Remove key text ${n + 1} of ${name}`} onClick={() => set(camp.keyTexts.filter((_, j) => j !== n))}>Remove</button>
        </div>
      ))}
      <button type="button" className="btn" aria-label={`Add a text to ${name}`} onClick={() => set([...camp.keyTexts, { title: '' }])}>Add a text</button>
    </fieldset>
  );
}
