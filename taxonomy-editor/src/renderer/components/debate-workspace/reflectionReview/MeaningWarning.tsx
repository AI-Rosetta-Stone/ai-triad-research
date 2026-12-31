// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3924 (Design's drawing, PI D-360): the warning above a card's buttons.

import type { AttachedCounts } from '@lib/debate/reflectionReview/meaningChange';
import type { CardMeaning } from './useMeaningCheck';
import './MeaningWarning.css';

const counted = (n: number, one: string, many: string): string | null => (n === 0 ? null : `${n} ${n === 1 ? one : many}`);

/** "8 smaller ideas, 5 sources and 3 links to other ideas"; kinds with none are left out. */
export function attachedWords({ children, sources, links }: AttachedCounts): string {
  const parts = [
    counted(children, 'smaller idea', 'smaller ideas'),
    counted(sources, 'source', 'sources'),
    counted(links, 'link to other ideas', 'links to other ideas'),
  ].filter((p): p is string => p !== null);
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function MeaningWarning({ meaning: { check, warningId, title } }: { meaning: CardMeaning }) {
  if (!check) return null;
  if (check.rules.length === 0) {
    return check.unchecked ? <p className="meaning-unchecked" role="status">⚠ Couldn’t check whether this changes what the idea means.</p> : null;
  }
  return (
    <div className="meaning-warning" id={warningId} role="status">
      <strong className="meaning-warning-head">⚠ This may turn it into a different idea</strong>
      {title === undefined
        ? <p>Attached to it: <strong>{attachedWords(check.attached)}</strong>. They were written for the old wording and may not fit the new one.</p>
        : <p>“{title}” has <strong>{attachedWords(check.attached)}</strong> attached. They may not fit the new wording.</p>}
    </div>
  );
}

/** The main button while the card warns. */
export function SaveAsNewButton({ meaning, disabled }: { meaning: CardMeaning; disabled: boolean }) {
  if (!meaning.warned) return null;
  return <button type="button" className="btn btn-primary rp-btn-approve" aria-describedby={meaning.warningId} disabled={disabled} onClick={meaning.saveAsNew}>Save as a new idea</button>;
}

export function NewIdeaNote({ meaning }: { meaning: CardMeaning }) {
  return meaning.warned ? <span className="meaning-new-note">A new idea starts with nothing attached. The one you have stays as it is.</span> : null;
}
