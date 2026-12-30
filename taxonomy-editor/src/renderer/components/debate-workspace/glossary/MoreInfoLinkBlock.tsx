// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1861 (Design p/14#562): the optional 'More info link' block of the 'Also add' entity and organization forms, directly under Type: a collapsed disclosure with
// one URL and its label. Errors show on blur and on a Save attempt, in each field's own error slot (aria-describedby, an icon: never colour alone).
import { useId, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { labelCountShown, LABEL_MAX, linkProblem, suggestedLabel, type MoreInfoFields } from './moreInfoLinkLogic';
import { WithOpenWindowIcon } from '../../shared/OpenWindowIcon';

interface Props {
  fields: MoreInfoFields;
  /** Show the errors now (a Save was attempted); otherwise a field's error shows after it has been left. */
  showErrors: boolean;
  onChange: (p: Partial<MoreInfoFields>) => void;
}

function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return <span id={id} role="alert" className="glossary-error glossary-link-error"><AlertCircle aria-hidden="true" size={14} /> {message}</span>;
}

interface FieldProps { fields: MoreInfoFields; error: string | null; onChange: Props['onChange']; onLeft: () => void }

function UrlField({ fields, error, onChange, onLeft }: FieldProps) {
  const id = useId(); const helpId = useId(); const errId = useId();
  return (
    <div className="glossary-field">
      <label htmlFor={id}>More info URL</label>
      <input id={id} type="url" inputMode="url" placeholder="https://en.wikipedia.org/wiki/..." value={fields.refUrl}
        aria-invalid={!!error || undefined} aria-describedby={error ? `${helpId} ${errId}` : helpId}
        onChange={(e) => onChange({ refUrl: e.target.value })}
        onBlur={() => { onLeft(); const label = suggestedLabel(fields.refUrl, fields.refLabel); if (label) onChange({ refLabel: label }); }} />
      <span id={helpId} className="glossary-muted">A page where a reader can learn more. It shows on the term card as <WithOpenWindowIcon text={`More info: ${fields.refLabel.trim() || '{label}'}`} />.</span>
      <FieldError id={errId} message={error} />
    </div>
  );
}

function LabelField({ fields, error, onChange, onLeft }: FieldProps) {
  const id = useId(); const errId = useId(); const countId = useId();
  const count = labelCountShown(fields.refLabel);
  const describedBy = [error ? errId : '', count ? countId : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="glossary-field">
      <label htmlFor={id}>Label</label>
      <input id={id} type="text" placeholder="e.g. Wikipedia" value={fields.refLabel} aria-invalid={!!error || undefined} aria-describedby={describedBy}
        onChange={(e) => onChange({ refLabel: e.target.value })} onBlur={onLeft} />
      {count && <span id={countId} aria-live="polite" className="glossary-muted">{fields.refLabel.length} / {LABEL_MAX}</span>}
      <FieldError id={errId} message={error} />
    </div>
  );
}

export function MoreInfoLinkBlock({ fields, showErrors, onChange }: Props) {
  const [left, setLeft] = useState<{ refUrl: boolean; refLabel: boolean }>({ refUrl: false, refLabel: false });
  const problem = linkProblem(fields);
  const shownFor = (field: 'refUrl' | 'refLabel'): string | null => (problem?.field === field && (showErrors || left[field]) ? problem.message : null);
  return (
    <details className="glossary-more glossary-more-info" open={!!(fields.refUrl || fields.refLabel) || undefined}>
      <summary>More info link (optional)</summary>
      <UrlField fields={fields} error={shownFor('refUrl')} onChange={onChange} onLeft={() => setLeft(l => ({ ...l, refUrl: true }))} />
      <LabelField fields={fields} error={shownFor('refLabel')} onChange={onChange} onLeft={() => setLeft(l => ({ ...l, refLabel: true }))} />
    </details>
  );
}
