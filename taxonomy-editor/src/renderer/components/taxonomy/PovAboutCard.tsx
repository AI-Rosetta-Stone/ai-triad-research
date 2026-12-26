// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1395 (Design D-36 A, t/1379): the introduction at the top of a camp's Taxonomy page: 'About the Skeptic perspective', the
// full summary (Comp-Linguist's words, verbatim), and one button that opens the camp's Perspective profile. Visible in Simple and
// Advanced view (the Advanced scroll icon stays and opens the same dialog). Not collapsible: it is short, and it is the
// introduction. It renders only for the three camps, never for Situations or another Taxonomy tab.

import { useIsAiTopic } from '../../topic/useIsAiTopic';
import { POV_META } from '@lib/electron-shared/povMeta';
import { getPerspectiveProfile, PERSPECTIVE_ORDER, type PerspectiveCamp } from '@lib/electron-shared/perspectiveProfiles/index';
import { openPerspectiveProfile } from '../perspectiveProfile/openPerspectiveProfile';
import './PovAboutCard.css';

const isCamp = (pov: string): pov is PerspectiveCamp => (PERSPECTIVE_ORDER as readonly string[]).includes(pov);

export function PovAboutCard({ pov }: { pov: string }) {
  const aiTopic = useIsAiTopic();
  const camp = pov.toLowerCase();
  if (!aiTopic || !isCamp(camp)) return null;
  const name = POV_META[camp].label;
  const headingId = `pov-about-${camp}`;
  return (
    <section className="pov-about-card" aria-labelledby={headingId}>
      <h3 className="pov-about-heading" id={headingId}>
        <span className={`pov-about-dot pov-about-dot--${camp}`} aria-hidden="true" />
        About the {name} perspective
      </h3>
      <p className="pov-about-summary">{getPerspectiveProfile(camp).summary}</p>
      <button
        type="button"
        className="btn btn-secondary pov-about-button"
        aria-label={`Read the profile: ${name}`}
        onClick={() => openPerspectiveProfile({ camp })}
      >
        Read the profile
      </button>
    </section>
  );
}
