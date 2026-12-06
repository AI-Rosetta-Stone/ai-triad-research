// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1385 (Design D-36 A, t/1379): the Home 'Meet the three perspectives' strip. Three cards of equal size and weight in the fixed
// order (no card is primary), each with the camp name, the full summary, the one-line 'how they argue' and one button that opens
// the camp's profile. The words come verbatim from Comp-Linguist's profiles data (lib/electron-shared/perspectiveProfiles).
// The cards are not clickable as a whole: one control per card.

import { POV_META } from '@lib/electron-shared/povMeta';
import { listPerspectiveProfiles } from '@lib/electron-shared/perspectiveProfiles/index';
import { openPerspectiveProfile } from './perspectiveProfile/openPerspectiveProfile';
import './PerspectiveStrip.css';

export const PERSPECTIVE_STRIP_HEADING = 'Meet the three perspectives';
// Comp-Linguist p/188#13, accepted by Design on t/1385#2: 'by default' because Change voices lets a reader pick fewer.
export const PERSPECTIVE_STRIP_LEAD = 'Debates here use three perspectives by default. Get to know each one.';

export function PerspectiveStrip() {
  return (
    <section className="perspective-strip" aria-labelledby="perspective-strip-heading">
      <h2 className="perspective-strip-heading" id="perspective-strip-heading">{PERSPECTIVE_STRIP_HEADING}</h2>
      <p className="perspective-strip-lead">{PERSPECTIVE_STRIP_LEAD}</p>
      <ul className="perspective-strip-cards">
        {listPerspectiveProfiles().map(({ camp, profile }) => {
          const name = POV_META[camp].label;
          return (
            <li key={camp} className="perspective-strip-card">
              <h3 className="perspective-strip-name">
                <span className={`perspective-strip-dot perspective-strip-dot--${camp}`} aria-hidden="true" />
                {name}
              </h3>
              <p className="perspective-strip-summary">{profile.summary}</p>
              <p className="perspective-strip-argue"><strong>How they argue:</strong> {profile.howTheyArgueLine}</p>
              <button
                type="button"
                className="btn btn-secondary perspective-strip-button"
                aria-label={`Read the profile: ${name}`}
                onClick={() => openPerspectiveProfile({ camp })}
              >
                Read the profile
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
