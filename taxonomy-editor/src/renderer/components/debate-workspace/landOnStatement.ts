// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1678 (docs/ux/debate-statement-label.md §4, amended by Design's ruling t/1678#2): a link that says S3 must make obvious which card is S3. Landing on
// it opens the card if it was collapsed, scrolls it to the top of the transcript pane, outlines it and moves keyboard focus to its header, so a screen
// reader reads 'Statement S3, Safetyist, Response'. Like revealClaimCard there is no timer: the outline stays until focus leaves the header or another
// jump lands on a card.

import { setTurnCollapsed } from './turnCollapse';
import { scrollWithin } from '../../utils/scrollWithin';
import { whenEntryMounted } from './viewSwitcher';

export const LANDED_CLASS = 'stmt-landed';
const HEADER = '.debate-statement-header';

/** Opens the card (recorded as the reader's own choice, like the caret), then after a frame for it to lay out, scrolls to it, outlines it and focuses its header. */
export function landOnStatement(debateId: string | undefined, entryId: string): void {
  if (debateId) setTurnCollapsed(debateId, entryId, false);
  // t/1768: from the Report (no cards on the page) this switches to the Transcript first.
  whenEntryMounted(entryId, el => {
    document.querySelectorAll(`.${LANDED_CLASS}`).forEach(other => other.classList.remove(LANDED_CLASS)); // one landed card at a time
    scrollWithin(el, { block: 'start' });
    el.classList.add(LANDED_CLASS);
    const header = el.querySelector<HTMLElement>(HEADER);
    if (!header) return;
    header.tabIndex = -1;
    header.addEventListener('blur', () => el.classList.remove(LANDED_CLASS), { once: true });
    header.focus({ preventScroll: true });
  });
}
