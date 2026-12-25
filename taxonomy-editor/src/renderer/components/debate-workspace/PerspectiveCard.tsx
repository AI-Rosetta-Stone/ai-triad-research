// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1386 (Design spec t/1386#1, D-36 A): a perspective chip opens an 'About this perspective' card. One shared component;
// each surface adopts it in its own PR (debate Debaters strip and camp chips, Why camp tags, Chat, New Debate, Op-Ed,
// Home, the Taxonomy camp header).
//
// PerspectiveChip is the trigger: a button (aria-haspopup='dialog', aria-expanded) that looks openable (dotted underline,
// pointer cursor: it opens something). Its accessible name is its visible text plus a visually hidden ' about this
// perspective' (Design p/409#40: no aria-label, so a name like 'Accelerationist (6)' still contains what is shown).
// It opens on click, tap, Enter or Space; a chip inside a list row or disclosure does not toggle that row.
//
// PerspectiveCard is the card, on PopoverCard (t/1308): one open at a time, Esc and an outside press close it, focus
// returns to the chip; a bottom sheet on narrow windows (PopoverCard's own breakpoint, 700 px). It holds the camp's dot
// and name, the full popover summary (no clamp) and 'Read the full profile', which opens the profile dialog (t/1384, openPerspectiveProfile by default).

import { useState, type ReactNode } from 'react';
import { getPerspectiveProfile, type PerspectiveCamp } from '@lib/electron-shared/perspectiveProfiles';
import { openPerspectiveProfile } from '../perspectiveProfile/openPerspectiveProfile';
import { useTopicSeats } from '../../topic/seats';
import { useTopic } from '../../topic/TopicProvider';
import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { PopoverCard } from './PopoverCard';
import './PerspectiveCard.css';

export const PERSPECTIVE_CARD_TITLE = 'About this perspective';
export const READ_FULL_PROFILE = 'Read the full profile';
/** Read after the chip's visible text (after a space); visually hidden. */
export const CHIP_NAME_SUFFIX = 'about this perspective';

/** Opens the full perspective profile (t/1384's openPerspectiveProfile). */
export type OpenProfile = (opts: { camp: PerspectiveCamp }) => void;

export function PerspectiveCard({ camp, anchor, onClose, openProfile }: {
  camp: PerspectiveCamp; anchor: HTMLElement; onClose: () => void; openProfile: OpenProfile;
}) {
  const profile = getPerspectiveProfile(camp);
  const name = useTopicSeats().find(s => s.key === camp)?.label ?? camp; // the topic's seat label (t/3128)
  return (
    <PopoverCard anchor={anchor} onClose={onClose} title={PERSPECTIVE_CARD_TITLE}>
      <p className="perspective-card-camp">
        <span className={`perspective-card-dot perspective-card-dot--${camp}`} aria-hidden="true" />
        {name}
      </p>
      <p className="perspective-card-summary">{profile.popoverSummary}</p>
      <button
        type="button"
        className="perspective-card-profile"
        // Close first, so focus is back on the chip when the profile dialog opens; the dialog returns focus there.
        onClick={() => { onClose(); openProfile({ camp }); }}
      >
        {READ_FULL_PROFILE}
      </button>
    </PopoverCard>
  );
}

/** Read after the visible camp name on a button that opens the profile directly (Design p/409#46, p/409#53). */
export const PROFILE_BUTTON_SUFFIX = 'perspective, read the profile';

/** t/1398, t/1450: a camp tag inside a popup or modal opens the profile dialog itself, never a card on top of it (a card is
 *  outside the popup, so a press in it would close the popup and lose the click). `beforeOpen` closes the host and moves
 *  focus to where the dialog should return it; the dialog (useDialog) returns focus to whatever had it when it opened. */
export function PerspectiveProfileButton({ camp, className, beforeOpen, openProfile = openPerspectiveProfile, children }: {
  camp: PerspectiveCamp;
  className?: string;
  beforeOpen: () => void;
  openProfile?: OpenProfile;
  /** The visible text: the camp name. */
  children: ReactNode;
}) {
  // t/3350: the profiles describe the AI topic's camps only; another topic's camp is a plain tag.
  if (!isBuiltinTopic(useTopic())) return <span data-camp={camp} className={className}>{children}</span>;
  return (
    <button
      type="button"
      data-camp={camp}
      className={`perspective-profile-button${className ? ` ${className}` : ''}`}
      onClick={() => { beforeOpen(); openProfile({ camp }); }}
    >
      {children}
      {' '}<span className="perspective-chip-sr">{PROFILE_BUTTON_SUFFIX}</span>
    </button>
  );
}

export function PerspectiveChip({ camp, openProfile = openPerspectiveProfile, className, nameSuffix = CHIP_NAME_SUFFIX, children }: {
  camp: PerspectiveCamp;
  /** The visually hidden words read after the visible text. Default 'about this perspective'; a trigger whose visible text
   *  already says 'About' passes its own (t/1399: 'About' + hidden 'Accelerationist perspective'). */
  nameSuffix?: string;
  /** Defaults to the one shared opener (t/1384); a test may pass its own. */
  openProfile?: OpenProfile;
  /** The surface's own chip classes; the chip adds only the openable cue. */
  className?: string;
  /** The visible text, e.g. 'Accelerationist' or 'Accelerationist (6)'. */
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const builtin = isBuiltinTopic(useTopic());
  if (!builtin) return <span data-camp={camp} className={className}>{children}</span>; // t/3350: no profile for another topic's camp
  return (
    <>
      <button
        type="button"
        data-camp={camp}
        className={`perspective-chip${className ? ` ${className}` : ''}`}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={e => {
          e.stopPropagation(); // inside a row or a disclosure, the chip opens its card and does not toggle the row
          const el = e.currentTarget;
          setAnchor(a => (a ? null : el));
        }}
      >
        {children}
        {/* The space is its own text node: a name computation trims a hidden span's leading space ('(6)about'). */}
        {' '}<span className="perspective-chip-sr">{nameSuffix}</span>
      </button>
      {anchor && <PerspectiveCard camp={camp} anchor={anchor} onClose={() => setAnchor(null)} openProfile={openProfile} />}
    </>
  );
}
