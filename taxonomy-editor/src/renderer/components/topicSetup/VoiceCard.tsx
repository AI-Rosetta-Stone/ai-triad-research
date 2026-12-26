// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 5: one camp's voice: the first sentence, the fields, and its own Approve.

import { VOICE_FIELDS, emptyFields, fieldText, summaryOf, withField, type Voice } from './voiceDraft';

export function VoiceCard({ name, voice, approved, busy, onChange, onApprove }: {
  name: string; voice: Voice; approved: boolean; busy: boolean;
  onChange: (voice: Voice) => void; onApprove: () => void;
}) {
  const empty = emptyFields(voice);
  return (
    <section className="topic-voice" aria-label={`Voice of ${name}`}>
      <div className="topic-point-head">
        <h2>{name}</h2>
        <span className="topic-point-state">{approved ? 'Approved' : 'Not approved'}</span>
      </div>
      <p>{summaryOf(voice)}</p>
      <details>
        <summary>Edit the voice</summary>
        {VOICE_FIELDS.map(field => (
          <label key={field.label} className="topic-voice-field">{field.label}
            <textarea rows={field.list ? 3 : 2} value={fieldText(voice, field)} disabled={busy} onChange={e => onChange(withField(voice, field, e.target.value))} />
          </label>
        ))}
      </details>
      {empty.length > 0 && <p className="topic-status-note">Still empty: {empty.join(', ')}.</p>}
      {!approved && <button type="button" className="btn btn-primary" disabled={busy || empty.length > 0} onClick={onApprove}>Approve this voice</button>}
    </section>
  );
}
