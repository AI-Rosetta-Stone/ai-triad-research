// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Camp tags for the Op-Ed Studies library page (t/3703). A fixed palette per the redesign spec
// (C:\tmp\HANDOFF-library-pages.md §2) — literal oklch values, NOT theme-reactive, unlike the
// existing CampGlyph/theme-cssVar chips used elsewhere in the app. Page-specific per the t/3702/
// t/3703 shared/per-page split (Camps is a page-specific column renderer).

import type { PovKey } from '../../../../../lib/oped/types';
import { resolveCampKey } from './povResolve';
import type { TopicContext } from '@lib/topic/browser';
import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { useTopic } from '../../topic/TopicProvider';
import type { PerspectiveCamp } from '@lib/electron-shared/perspectiveProfiles';
import { PovShortLabel } from '../shared/PovShortLabel';
import { PerspectiveChip } from '../debate-workspace/PerspectiveCard';
import './OpEdCampTags.css';

const CAMP_LABEL: Record<'acc' | 'saf' | 'skp', string> = {
  acc: 'Acc',
  saf: 'Saf',
  skp: 'Skp',
};

const CAMP_FULL: Record<'acc' | 'saf' | 'skp', string> = { acc: 'Accelerationist', saf: 'Safetyist', skp: 'Skeptic' };
const CAMP_PROFILE: Record<'acc' | 'saf' | 'skp', PerspectiveCamp> = { acc: 'accelerationist', saf: 'safetyist', skp: 'skeptic' };

/** A camp of another topic, by its key or node-id prefix (t/3348). The colour follows `data-camp`; the AI topic's 'About' card is its own. */
function TopicTag({ topic, pov }: { topic: TopicContext; pov: string }) {
  const camp = topic.campByKey(pov) ?? topic.campByPrefix(pov);
  if (!camp) return null;
  return (
    <span className="oped-camptag" data-camp={camp.prefix}>
      <span className="oped-camptag-dot" aria-hidden="true" />
      <PovShortLabel short={camp.shortLabel} full={camp.label} />
    </span>
  );
}

/**
 * `about` (default false; t/1394, D-36 A): each tag is a PerspectiveChip, a button that opens the 'About this perspective' card for its
 * camp (accessible name: the full camp name plus ' about this perspective'). The Op-Ed Studies table and the Debate list's Camps column
 * pass it. It is opt-in because Chat wraps this component in its own chip (t/1399), and a chip in a chip is a button in a button.
 * The library rows are clickable divs, so the chip stops its own click, and the tags stop Enter and Space from reaching the row's key
 * handler (which would open the row and cancel the chip's click).
 */
export function OpEdCampTags({ camps, about = false }: { camps: PovKey[]; about?: boolean }) {
  const topic = useTopic();
  return (
    <span
      className="oped-camptags"
      onKeyDown={about ? e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); } : undefined}
    >
      {camps.map(pov => {
        if (!isBuiltinTopic(topic)) return <TopicTag key={pov} topic={topic} pov={pov} />;
        const camp = resolveCampKey(pov);
        if (!camp) return null;
        const cls = `oped-camptag oped-camptag-${camp}`;
        const label = (
          <>
            <span className="oped-camptag-dot" aria-hidden="true" />
            <PovShortLabel short={CAMP_LABEL[camp]} full={CAMP_FULL[camp]} />
          </>
        );
        return about
          ? <PerspectiveChip key={pov} camp={CAMP_PROFILE[camp]} className={cls}>{label}</PerspectiveChip>
          : <span key={pov} className={cls} data-camp={camp}>{label}</span>;
      })}
    </span>
  );
}
