// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The plain-description Regenerate button (t/1898). A hand-fixed description (provenance human-edited or agent-corrected) must
// not be overwritten, so the button is LOCKED: aria-disabled (still focusable, a click does nothing) with a visible reason line
// tied to it by aria-describedby, so the reason reaches keyboard, touch and screen-reader users (a title on a `disabled` button
// reaches none of them). A description still being generated (generating) keeps the native `disabled` look.

import { useId } from 'react';
import './RegenerateButton.css';

export const REGENERATE_LOCKED_REASON = 'Fixed by hand. Edit the formal description to replace it.';

interface RegenerateButtonProps {
  /** The caller's existing button class, so the button keeps its place in each toolbar. */
  className: string;
  /** The plain description is still being generated. */
  generating: boolean;
  /** The description was fixed by hand: Regenerate would overwrite the fix. */
  locked: boolean;
  onRegenerate: () => void;
}

export function RegenerateButton({ className, generating, locked, onRegenerate }: RegenerateButtonProps) {
  const reasonId = useId();
  return (
    <>
      <button
        type="button"
        className={`${className} regenerate-btn`}
        disabled={generating && !locked}
        aria-disabled={locked || undefined}
        aria-describedby={locked ? reasonId : undefined}
        onClick={() => { if (!locked) onRegenerate(); }}
      >
        &#8635; Regenerate
      </button>
      {locked && <span id={reasonId} className="regenerate-reason">{REGENERATE_LOCKED_REASON}</span>}
    </>
  );
}
