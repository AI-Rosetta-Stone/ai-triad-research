// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3341 step 3, the teaching view: two sub-topics at once, one paragraph per perspective. The first pair arrives with the proposal.

import { useState } from 'react';
import type { CampCardValue, Contrast } from './campDraft';

export interface SubtopicName { id: string; label: string }

export function CampTeaching({ camps, contrast, subtopics, busy, onShowPair }: {
  camps: CampCardValue[];
  contrast: Contrast[];
  subtopics: SubtopicName[];
  busy: boolean;
  onShowPair: (ids: [string, string]) => void;
}) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const label = (id: string) => subtopics.find(s => s.id === id)?.label ?? id;
  const pick = (name: string, value: string, set: (id: string) => void) => (
    <label className="topic-field">{name}
      <select value={value} onChange={e => set(e.target.value)}>
        <option value="">Choose a sub-topic</option>
        {subtopics.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
    </label>
  );
  return (
    <section aria-labelledby="topic-teaching-title">
      <h3 id="topic-teaching-title">See how each perspective sees a sub-topic</h3>
      {contrast.map(row => (
        <div key={row.subtopic}>
          <h4>{label(row.subtopic)}</h4>
          <div className="topic-contrast">
            {camps.map(camp => (
              <p key={camp.key} className={`topic-camp topic-camp--${camp.slot}`}>
                <strong>{camp.label}</strong> {row.views.find(v => v.campKey === camp.key)?.paragraph ?? 'Nothing written for this perspective yet.'}
              </p>
            ))}
          </div>
        </div>
      ))}
      {subtopics.length >= 2 && (
        <div className="topic-pair">
          {pick('First sub-topic', first, setFirst)}
          {pick('Second sub-topic', second, setSecond)}
          <button type="button" className="btn" disabled={busy || !first || !second || first === second} onClick={() => onShowPair([first, second])}>Show another pair</button>
        </div>
      )}
    </section>
  );
}
