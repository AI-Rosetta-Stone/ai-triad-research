// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1175 (t/1170, Design spec t/1170#2): says so when a grounded-search result fell back.
//   'none'   -> one inline info line (role=note) on the fact-check card: no web sources, the result rests on the model's own knowledge.
//   'tavily' -> nothing in the Simple view; a muted "Sources from fallback search" label in the Advanced view.
//   'google' or absent (old data, desktop path, or a check that never asked for web search) -> nothing. Absent is never read as 'none'.
// Presentational only: the caller passes the value kept on the fact-check / synthesis it belongs to.

import './GroundingNotice.css';

export type GroundingKind = 'google' | 'tavily' | 'none';

const NO_WEB_SOURCES_LEAD = 'No web sources for this claim check.';
export const NO_WEB_SOURCES_TEXT = "No web sources for this claim check. Web search was unavailable, so this result rests on the model's own knowledge.";
export const FALLBACK_SOURCES_TEXT = 'Sources from fallback search';
/** t/3411: a check a person asked for with no saved web source. */
export const NO_RECORDED_SOURCES_TEXT = 'No web sources were recorded for this check.';
/** t/3411: an automatic check with no recorded web search. */
export const UNSEARCHED_AUTO_TEXT = "No web search was recorded for this automatic check. The result is the model's own answer.";

/** Narrows the untyped server value; anything unknown counts as absent. */
export function groundingOf(value: unknown): GroundingKind | undefined {
  return value === 'google' || value === 'tavily' || value === 'none' ? value : undefined;
}

export function GroundingNotice({ grounding, advanced = false, unsearchedAuto = false, noRecordedSources = false, searchOff }: { grounding: GroundingKind | undefined; advanced?: boolean; unsearchedAuto?: boolean; noRecordedSources?: boolean; searchOff?: string }) {
  // The 'none' grounding says more (search was unavailable), so it wins over the plain no-sources line.
  const recorded = grounding === 'none' ? NO_WEB_SOURCES_TEXT : noRecordedSources ? NO_RECORDED_SOURCES_TEXT : undefined;
  // t/3938: a saved reason says more than any of them.
  const text = searchOff ? `${NO_WEB_SOURCES_LEAD} ${searchOff}` : unsearchedAuto ? UNSEARCHED_AUTO_TEXT : recorded;
  if (text) {
    return (
      <p className="debate-grounding-notice" role="note">
        <span className="debate-grounding-notice-icon" aria-hidden="true">i</span>
        <span>{text}</span>
      </p>
    );
  }
  if (grounding === 'tavily' && advanced) {
    return <p className="debate-grounding-label">{FALLBACK_SOURCES_TEXT}</p>;
  }
  return null;
}
