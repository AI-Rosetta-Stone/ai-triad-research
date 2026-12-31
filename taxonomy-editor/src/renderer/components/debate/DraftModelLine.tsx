// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3868: why a draft debate can't run on the chosen model, and what to do about it (Design, t/3868#7).

import { draftModelOff, draftModelRemedy, draftOffLine, draftUntestedNote, existingDraftRemedy } from '../../bridge/draftModel';
import type { DraftAccess } from '../../bridge/draftFreeTier';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import './DraftModelLine.css';

/** What the model rule says about starting a new debate with `model`. */
export interface DraftStartGate {
  model: string;
  off: boolean;
  untested?: string;
  /** Start stays focusable and says why it is off. */
  aria: { 'aria-disabled'?: true; 'aria-describedby'?: string };
}

const START_LINE_ID = 'ndd-draft-model-off';

/** The free-tier line (t/3859), when it applies, is the only one shown. */
export function draftStartGate(drafting: boolean, access: DraftAccess, model: string): DraftStartGate {
  const applies = drafting && access === 'open';
  const off = applies && draftModelOff(model);
  return {
    model, off,
    untested: applies ? draftUntestedNote(model) : undefined,
    aria: off ? { 'aria-disabled': true, 'aria-describedby': START_LINE_ID } : {},
  };
}

/** Whether Start goes through: it stays clickable-looking and focusable when only the model stands in the way. */
export const startAllowed = (canStart: boolean, gate: DraftStartGate): boolean => canStart && !gate.off;

/** The line by Start: why it is off, or that the model is untested. */
export function DraftStartModelNotes({ gate, hasKey, onSwitch }: { gate: DraftStartGate; hasKey: Readonly<Record<string, boolean>>; onSwitch: (model: string) => void }) {
  return (
    <>
      {gate.off && <DraftModelLine id={START_LINE_ID} model={gate.model} hasKey={Object.keys(hasKey).length ? hasKey : null} onSwitch={onSwitch} />}
      {gate.untested && <p className="ndd-settings-field-hint">{gate.untested}</p>}
    </>
  );
}

export interface DraftModelLineProps {
  model: string;
  /** Null while the keys are still being asked about: the line shows without a remedy. */
  hasKey: Readonly<Record<string, boolean>> | null;
  id?: string;
  /** Offered only when the switch can be made from here; an existing debate keeps the company its author chose. */
  onSwitch?: (model: string) => void;
  /** An existing debate: its text stays readable. */
  existing?: boolean;
}

/** What to add: one company's key, or one of several (Design, t/3887). No company name holds " or ". */
const keyWanted = (companies: string): string => (companies.includes(' or ')
  ? `a key for one of these: ${companies}`
  : `${/^[AEIOU]/.test(companies) ? 'an' : 'a'} ${companies} key`);

export function DraftModelLine({ model, hasKey, id, onSwitch, existing }: DraftModelLineProps) {
  const remedy = existing ? existingDraftRemedy(model, hasKey) : hasKey ? draftModelRemedy(model, hasKey) : undefined;
  return (
    <div id={id} role="status" className="ndd-draft-off">
      <p className="ndd-start-hint">
        {draftOffLine(model)}
        {remedy?.kind === 'key' && <> To use it, add {keyWanted(remedy.companies)}. <button type="button" className="ndd-start-hint-link ndd-draft-add-key" onClick={() => useSettingsDialog.getState().open('apiKeys')}>Add a key</button></>}
        {remedy?.kind === 'new-debate' && <> To run this draft with {remedy.companies}, start a new Test my draft debate.</>}
        {remedy?.kind === 'switch' && onSwitch && <> <button type="button" className="ndd-start-hint-link" onClick={() => onSwitch(remedy.model)}>Switch to {remedy.label}</button>
          {remedy.company && <> Switching sends your draft to {remedy.company} instead.</>}</>}
        {existing && <> You can still read and export it.</>}
      </p>
    </div>
  );
}
