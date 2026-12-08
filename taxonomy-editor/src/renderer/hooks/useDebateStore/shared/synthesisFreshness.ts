// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1634 (t/1633): how many fact checks have been added since the synthesis was written. Derived from the transcript, with no new
// field: it counts the 'fact-check' entries after the LATEST 'concluding' (synthesis) entry. A debate with no synthesis has nothing to
// be out of date, so it answers 0. After a regenerated synthesis the count is 0 again. DebateWorkspace builds the banner on this (t/1635).
import type { DebateSession } from '@lib/debate/types';

export function factChecksSinceSynthesis(debate: Pick<DebateSession, 'transcript'> | null | undefined): number {
  const transcript = debate?.transcript;
  if (!Array.isArray(transcript)) return 0;
  let lastSynthesis = -1;
  for (let i = transcript.length - 1; i >= 0; i--) {
    if (transcript[i]?.type === 'concluding') { lastSynthesis = i; break; }
  }
  if (lastSynthesis === -1) return 0;
  let n = 0;
  for (let i = lastSynthesis + 1; i < transcript.length; i++) if (transcript[i]?.type === 'fact-check') n++;
  return n;
}
