// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3592: the person's text from before the proposal in the box, so a newer proposal never hides it or replaces it.

import type { ReviewText } from '@lib/debate/reflectionReview/types';
import { ReplaceButton } from './ReplaceButton';

interface Props {
  earlier: ReviewText | undefined;
  /** What the box holds. */
  shown: ReviewText;
  /** The box holds the person's own edit. */
  edited: boolean;
  disabled: boolean;
  onUse: (text: ReviewText) => void;
}

export function EarlierText({ earlier, shown, edited, disabled, onUse }: Props) {
  if (!earlier || (earlier.label === shown.label && earlier.description === shown.description)) return null;
  return (
    <section className="past-edit-box" aria-label="Your earlier text">
      <div className="past-edit-boxhead">
        <h2>Your earlier text</h2>
        <ReplaceButton label="Use my earlier text" question="Replace your edited text with your earlier text?" edited={edited} disabled={disabled} onReplace={() => onUse(earlier)} />
      </div>
      <p className="past-edit-meta">You typed or saved this earlier. The proposal may have changed since.</p>
      <div className="past-edit-wording-title">{earlier.label}</div>
      <p className="past-edit-pre">{earlier.description}</p>
    </section>
  );
}
