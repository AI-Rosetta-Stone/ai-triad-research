// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3592: the person's text from before the proposal in the box, so a newer proposal never hides it or replaces it.

import type { ReviewText } from '@lib/debate/reflectionReview/types';

export function EarlierText({ earlier, shown, disabled, onUse }: { earlier: ReviewText | undefined; shown: ReviewText; disabled: boolean; onUse: (text: ReviewText) => void }) {
  if (!earlier || (earlier.label === shown.label && earlier.description === shown.description)) return null;
  return (
    <section className="past-edit-box" aria-label="Your earlier text">
      <div className="past-edit-boxhead">
        <h2>Your earlier text</h2>
        <button type="button" className="btn" disabled={disabled} onClick={() => onUse(earlier)}>Use my earlier text</button>
      </div>
      <p className="past-edit-meta">You typed or saved this before the proposal shown above.</p>
      <div className="past-edit-wording-title">{earlier.label}</div>
      <p className="past-edit-pre">{earlier.description}</p>
    </section>
  );
}
