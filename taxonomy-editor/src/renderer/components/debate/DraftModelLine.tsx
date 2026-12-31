// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3868: why a draft debate can't run on the chosen model, and what to do about it (Design, t/3868#7).

import { draftModelRemedy, draftOffLine } from '../../bridge/draftModel';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';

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

export function DraftModelLine({ model, hasKey, id, onSwitch, existing }: DraftModelLineProps) {
  const remedy = hasKey ? draftModelRemedy(model, hasKey) : undefined;
  const canSwitch = remedy?.kind === 'switch' && !!onSwitch && !(existing && remedy.company);
  return (
    <div id={id} role="status" className="ndd-draft-off">
      <p className="ndd-start-hint">
        {draftOffLine(model)}
        {remedy?.kind === 'key' && <> To use it, add {/^[AEIOU]/.test(remedy.companies) ? 'an' : 'a'} {remedy.companies} key. <button type="button" className="ndd-start-hint-link" onClick={() => useSettingsDialog.getState().open('apiKeys')}>Add a key</button></>}
        {canSwitch && <> <button type="button" className="ndd-start-hint-link" onClick={() => onSwitch(remedy.model)}>Switch to {remedy.label}</button>
          {remedy.company && <> Switching sends your draft to {remedy.company} instead.</>}</>}
        {existing && <> You can still read and export it.</>}
      </p>
    </div>
  );
}
