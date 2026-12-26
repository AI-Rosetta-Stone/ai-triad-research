// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1393 (Design D-36 A, t/1379): the 'Profile' link beside a perspective choice (the New Debate dialog). A button styled as a link
// that opens the camp's Perspective profile; it sits OUTSIDE the choice's <label>, so it never changes the checkbox. Its accessible
// name is 'Profile: <Camp>' (contains the visible 'Profile'), and focus returns to it when the profile closes (the dialog restores it).

import { useIsAiTopic } from '../../topic/useIsAiTopic';
import { POV_META } from '@lib/electron-shared/povMeta';
import { getPerspectiveProfile, PERSPECTIVE_ORDER, SKEPTIC_VARIANTS, type PerspectiveCamp, type SkepticVariant } from '@lib/electron-shared/perspectiveProfiles/index';
import { openPerspectiveProfile } from './openPerspectiveProfile';
import './ProfileLink.css';

const asCamp = (id: string): PerspectiveCamp | null => ((PERSPECTIVE_ORDER as readonly string[]).includes(id) ? (id as PerspectiveCamp) : null);

/** The one-line 'how they argue' text of a camp, or null when the id is not one of the three camps. */
export function howTheyArgueLine(id: string): string | null {
  const camp = asCamp(id);
  return camp ? getPerspectiveProfile(camp).howTheyArgueLine : null;
}

/** `seatTag` is the Skeptic's chosen variant tag, when it has one: the profile then opens on that variant. */
export function ProfileLink({ pov, seatTag }: { pov: string; seatTag?: string }) {
  const aiTopic = useIsAiTopic();
  const camp = asCamp(pov);
  if (!aiTopic || !camp) return null;
  const variant = camp === 'skeptic' && (SKEPTIC_VARIANTS as readonly string[]).includes(seatTag ?? '') ? (seatTag as SkepticVariant) : undefined;
  return (
    <button
      type="button"
      className="profile-link"
      aria-label={`Profile: ${POV_META[camp].label}`}
      onClick={() => openPerspectiveProfile({ camp, variant })}
    >
      Profile
    </button>
  );
}
