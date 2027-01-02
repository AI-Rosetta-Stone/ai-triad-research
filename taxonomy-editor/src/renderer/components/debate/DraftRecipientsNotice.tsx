// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3809: who will receive the draft, shown under the draft fields before Start. Design's words (t/3809#13).

import { companyName, recipientWarnings, type DraftCompanies } from './draftRecipients';

const AFTER_CHECK = 'Nothing goes to an AI company until you have checked the passages.';
const upperFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function line({ run, check }: DraftCompanies, useBoth: boolean): string {
  const runName = companyName(run);
  if (run === 'ollama' && !(check && useBoth)) return 'Your draft goes to your own Ollama server, not to an AI company.';
  if (!check) return `${runName} receives your draft, under its terms. ${AFTER_CHECK}`;
  const sent = useBoth
    ? `${upperFirst(runName)} runs the debate and ${companyName(check)} checks the list of problems. Both receive text from your draft, under their own terms.`
    : `${runName} receives your draft, under its terms. Nothing goes to ${companyName(check)}.`;
  return `${sent} ${AFTER_CHECK}`;
}

export function DraftRecipientsNotice({ companies, useBoth, onUseBoth }: { companies: DraftCompanies; useBoth: boolean; onUseBoth: (v: boolean) => void }) {
  return (
    <fieldset className="ndd-recipients">
      <legend className="ndd-field-label">Who will receive your draft</legend>
      {companies.check && (
        <>
          <label className="ndd-recipients-choice">
            <input type="radio" name="ndd-recipients" checked={useBoth} onChange={() => onUseBoth(true)} /> Use both companies
          </label>
          <label className="ndd-recipients-choice">
            <input type="radio" name="ndd-recipients" checked={!useBoth} onChange={() => onUseBoth(false)} /> Use only {companyName(companies.run)}
          </label>
        </>
      )}
      <p className="ndd-settings-field-hint">{line(companies, useBoth)}</p>
      {recipientWarnings(companies, useBoth).map(note => (
        <p key={note} className="ndd-settings-field-hint ndd-recipients-warning"><span aria-hidden="true">⚠ </span>{note}</p>
      ))}
    </fieldset>
  );
}
