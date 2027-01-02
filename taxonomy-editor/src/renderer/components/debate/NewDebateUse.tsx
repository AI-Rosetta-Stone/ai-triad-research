// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3772: the switch at the top of New debate, and the Test my draft fields that replace the topic box.

import { DraftTestIntro } from '../debate-workspace/DraftTestIntro';
import { AutoGrowTextarea } from './AutoGrowTextarea';
import { DRAFT_PARTS_ENABLED } from './draftParts.flag';
import type { DraftCompanies } from './draftRecipients';
import { DraftRecipientsNotice } from './DraftRecipientsNotice';
import { DraftTierLine } from './DraftTierGate';
import { DRAFT_NEEDS_KEY, type DraftAccess } from '../../bridge/draftFreeTier';
import type { DebateUse, NewDebateDraft } from './newDebateDraft';
import './NewDebateUse.css';

const USES: ReadonlyArray<{ id: DebateUse; label: string }> = [
  { id: 'test_draft', label: 'Test my draft' },
  { id: 'research_story', label: 'Research a story' },
  { id: 'teach_argument', label: 'Teach an argument' },
  { id: 'explore', label: 'Explore a question' },
];

/** t/3859: `draftAccess` other than open leaves Test my draft visible but off, with the reason under the choices. */
export function DebateUseSwitch({ use, onChange, draftAccess = 'open' }: { use: DebateUse; onChange: (use: DebateUse) => void; draftAccess?: DraftAccess }) {
  // t/3831: the website doesn't list Test my draft at all while its switch is off (it is on in the desktop app, t/3885).
  const listed = DRAFT_PARTS_ENABLED || import.meta.env.VITE_TARGET !== 'web';
  const off = (id: DebateUse) => id === 'test_draft' && draftAccess !== 'open';
  return (
    <>
      <div className="ndd-use-switch" role="group" aria-label="What this debate is for">
        {USES.filter(u => listed || u.id !== 'test_draft').map(u => (
          <button key={u.id} type="button" className="ndd-use-btn" aria-pressed={u.id === use}
            aria-disabled={off(u.id) || undefined} aria-describedby={off(u.id) ? 'ndd-draft-off' : undefined}
            onClick={() => { if (!off(u.id)) onChange(u.id); }}>{u.label}</button>
        ))}
      </div>
      {listed && <DraftTierLine access={draftAccess} line={DRAFT_NEEDS_KEY} id="ndd-draft-off" />}
    </>
  );
}

export function DraftFields({ draft, isAnonymous, companies, noKey }: { draft: NewDebateDraft; isAnonymous: boolean; companies: DraftCompanies | null; noKey?: boolean }) {
  return (
    <div className="ndd-draft-fields">
      <DraftTestIntro />
      {draft.linking ? (
        <>
          <label className="ndd-field-label" htmlFor="ndd-draft-link">Link to your draft <span className="ndd-required-mark" aria-hidden="true">*</span></label>
          <input id="ndd-draft-link" type="url" className="ndd-input" value={draft.link} onChange={e => draft.setLink(e.target.value)} placeholder="https://…" autoFocus />
          <button type="button" className="ndd-source-link" onClick={() => draft.setLinking(false)}>Paste the text instead</button>
        </>
      ) : (
        <>
          <label className="ndd-field-label" htmlFor="ndd-draft">Your draft or proposal <span className="ndd-required-mark" aria-hidden="true">*</span></label>
          <AutoGrowTextarea id="ndd-draft" className="ndd-topic-primary" value={draft.text} onChange={e => draft.setText(e.target.value)} rows={5} maxHeight={240} placeholder="Paste your text here" autoFocus aria-required="true" />
          <div className="ndd-source-links">
            <button type="button" className="ndd-source-link" onClick={() => void draft.pickFile()}>Upload a file</button>
            {/* t/3839: a link's text is fetched by the server, so it can't be cut into parts here. */}
            {!isAnonymous && !DRAFT_PARTS_ENABLED && <button type="button" className="ndd-source-link" onClick={() => draft.setLinking(true)}>Add from a link</button>}
            {isAnonymous && <span className="ndd-source-links-note">(sign in to use links)</span>}
            {draft.fileName && <span className="ndd-file-name">{draft.fileName}</span>}
          </div>
        </>
      )}

      <label className="ndd-field-label" htmlFor="ndd-draft-decides">Who decides on it or reads it (optional)</label>
      <input id="ndd-draft-decides" type="text" className="ndd-input" value={draft.decides} onChange={e => draft.setDecides(e.target.value)} />
      <label className="ndd-field-label" htmlFor="ndd-draft-fixed">What is fixed and cannot change (optional)</label>
      <AutoGrowTextarea id="ndd-draft-fixed" className="ndd-input ndd-draft-fixed" value={draft.fixed} onChange={e => draft.setFixed(e.target.value)} rows={2} />
      <p className="ndd-settings-field-hint">Your answers to these two are saved with the debate and left out of exports. The critics don&rsquo;t see them.</p>
      <p className="ndd-settings-field-hint">AI critics argue from their own viewpoints. None is assigned to defend your draft.</p>
      <p className="ndd-settings-field-hint">A Test my draft debate can&rsquo;t be shared to the community.</p>
      {companies && !noKey && <DraftRecipientsNotice companies={companies} useBoth={draft.useBoth} onUseBoth={draft.setUseBoth} />}
      <p className="ndd-settings-field-hint">Nothing is sent yet.</p>
    </div>
  );
}
