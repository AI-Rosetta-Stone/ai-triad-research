// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useCallback, type JSX } from 'react';
import type { TopicContext } from '@lib/topic/browser';
import { useTopic } from '../../topic/TopicProvider';

export type CampKey = 'acc' | 'saf' | 'skp';
type Glyph = NonNullable<ReturnType<TopicContext['campByKey']>>['glyph'];
type GlyphName = Extract<Glyph, string>;

interface CampGlyphProps {
  /** A camp's key or node-id prefix in the topic on screen. */
  camp: string;
  size?: number;
  className?: string;
}

/** The platform's named glyphs (the manifest's `glyph`, lib/topic/schema.ts BUILTIN_GLYPHS), drawn on a 24x24 stroke grid. */
const PATHS: Record<GlyphName, JSX.Element> = {
  flame: (
    <>
      <path d="M8 14c0-3 2-5.5 4-8 2 2.5 4 5 4 8a4 4 0 0 1-8 0z" />
      <path d="M10 13.5c0-1.2 1-2.5 2-3.5 1 1 2 2.3 2 3.5a2 2 0 0 1-4 0z" />
    </>
  ),
  shield: <path d="M12 3l7 4v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V7l7-4z" />,
  // Bare "?" — reads as doubt/scrutiny (the Skeptic's stance) without the
  // circled-"?" Help affordance or the old bullseye's "selected radio" read (t/2415, Design t/2415#1).
  question: (
    <>
      <path d="M8.5 9.5a3.5 3.5 0 1 1 5.3 3c-1.1.8-1.8 1.4-1.8 2.8" />
      <path d="M12 18.5h0.01" />
    </>
  ),
  circle: <circle cx="12" cy="12" r="8" />,
  square: <rect x="5" y="5" width="14" height="14" rx="1" />,
  triangle: <path d="M12 4l9 16H3z" />,
  diamond: <path d="M12 3l8 9-8 9-8-9z" />,
  star: <path d="M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.2-5.6-3.1-5.6 3.1 1.2-6.2L3 9.6l6.3-.8z" />,
};

/** A camp's glyph as the topic declares it: a named glyph, or the pack's own stroke paths. Draws nothing for something that is no camp of the topic. */
export function CampGlyph({ camp, size = 16, className }: CampGlyphProps) {
  const topic = useTopic();
  const glyph: Glyph | undefined = (topic.campByKey(camp) ?? topic.campByPrefix(camp))?.glyph;
  if (!glyph) return null;
  return (
    <svg
      width={`${size / 16}em`}
      height={`${size / 16}em`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {typeof glyph === 'string' ? PATHS[glyph] : glyph.paths.map(d => <path key={d} d={d} />)}
    </svg>
  );
}

const POV_TO_CAMP: Record<string, CampKey> = {
  accelerationist: 'acc',
  safetyist: 'saf',
  skeptic: 'skp',
};

/** @deprecated [topic-wrapper] AI camps only; components use `useSpeakerCamp` (t/2757). Goes when the chat and workspace sites have moved. */
export function povToCamp(pov: string): CampKey | undefined {
  return POV_TO_CAMP[pov];
}

/** A speaker's camp prefix in the topic on screen (what `data-camp` and `CampGlyph` take), or undefined when the speaker is no camp of it. */
export function useSpeakerCamp(): (speaker: string) => string | undefined {
  const topic = useTopic();
  return useCallback((speaker: string) => topic.campByKey(speaker)?.prefix, [topic]);
}
