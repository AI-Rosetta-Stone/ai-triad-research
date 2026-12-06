// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1378 (Design p/14#347): who takes part in the next rounds. This was the 'Debaters:' toggle row on the debate page; it now lives in
// the Setup dialog, one checkbox per camp, at least one required. A camp that sits out keeps its 'sitting out' marker on the page,
// so the marker always has a control to undo it. Advanced view only (Design p/14#351): Simple shows the same camps as a read-out with
// the 'sitting out' marker and no control. Not shown to a reader of someone else's debate.

import { useDebateStore } from '../../hooks/useDebateStore';
import { usePreferencesStore } from '../../store/preferencesStore';
import { useShallow } from 'zustand/react/shallow';
import { POVER_INFO } from '../../types/debate';
import { AI_POVERS } from '@lib/debate/types';
import './NextRoundsSection.css';

export function NextRoundsSection() {
  const { activeDebate, togglePover, debateGenerating, communityReadOnly } = useDebateStore(
    useShallow(s => ({ activeDebate: s.activeDebate, togglePover: s.togglePover, debateGenerating: s.debateGenerating, communityReadOnly: s.communityReadOnly })),
  );
  const advanced = usePreferencesStore(st => st.viewMode) === 'advanced';
  if (!activeDebate || communityReadOnly) return null;
  const active = AI_POVERS.filter(p => activeDebate.active_povers.includes(p));
  const busy = !!debateGenerating;
  if (!advanced) {
    return (
      <section className="dsd-section">
        <div className="dsd-section-label">Taking part in next rounds</div>
        <ul className="nrs-list nrs-readout">
          {AI_POVERS.map(p => (
            <li key={p} className="nrs-option">
              <span className="nrs-name">{POVER_INFO[p].label}</span>
              {!active.includes(p) && <span className="nrs-out">sitting out</span>}
            </li>
          ))}
        </ul>
      </section>
    );
  }
  return (
    <section className="dsd-section">
      <fieldset className="nrs-fieldset" disabled={busy}>
        <legend className="dsd-section-label">Next rounds: who takes part</legend>
        <div className="nrs-list">
          {AI_POVERS.map(p => {
            const info = POVER_INFO[p];
            const checked = active.includes(p);
            const locked = checked && active.length === 1;
            const turns = activeDebate.transcript.filter(e => e.speaker === p && (e.type === 'statement' || e.type === 'opening')).length;
            return (
              <label key={p} className="nrs-option">
                <input
                  type="checkbox"
                  checked={checked}
                  // The last remaining camp cannot be unchecked: at least one must take part (the store enforces it too). It is
                  // aria-disabled, not disabled, so the box keeps its full-contrast border (Design p/14#356); the reason is in text.
                  aria-disabled={locked || undefined}
                  onChange={() => { if (!locked) void togglePover(p); }}
                />
                <span className="nrs-name">{info.label}</span>
                {turns > 0 && <span className="nrs-turns">({turns})</span>}
                {!checked && <span className="nrs-out">sitting out</span>}
                {locked && <span className="nrs-required">required: at least one camp must take part</span>}
              </label>
            );
          })}
        </div>
        <p className="nrs-note">
          A camp you remove stays out of the next rounds. Its turns so far stay in the transcript. {busy ? 'Available when the current round finishes.' : 'At least one camp must take part.'}
        </p>
      </fieldset>
    </section>
  );
}
