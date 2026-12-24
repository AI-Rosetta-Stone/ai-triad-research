// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2555: moved verbatim from DebateTab.tsx (split by concern; DebateTab.tsx re-exports the public names).

import type { DebateSession } from '../../types/debate';
import { normalizeDebateOrigin } from '@lib/debate/types';
import type { Seat } from '../../topic/seats';


// t/4678/t/4683: `inquiryJobId` is a legacy sibling of `origin`, not nested under it (persisted by
// the web host's old persistInquiryDebateSession as `{ ...session, origin: 'inquiry', inquiryJobId: jobId }`)
// — normalizeDebateOrigin (t/4679) needs both to recover `inquiry_id` from an old string-origin
// session. New sessions already carry the typed object and ignore the second argument.
export function debateOrigin(debate: DebateSession): ReturnType<typeof normalizeDebateOrigin> {
  return normalizeDebateOrigin(debate.origin, (debate as unknown as { inquiryJobId?: unknown }).inquiryJobId);
}

export const PHASE_LABELS: Record<string, string> = {
  setup: 'Setup',
  clarification: 'Awaiting input',
  'edit-claims': 'Editing',
  opening: 'Opening',
  debate: 'Active',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

export const SOURCE_TYPE_LABELS: Record<string, string> = {
  topic: 'Topic',
  document: 'Document',
  url: 'Web URL',
  situations: 'Cross-cutting',
};

/** Label and colour of each speaker of a debate: the topic's seats, and 'You' (t/2498: the one 'You' colour). */
export function povLabels(seats: readonly Seat[]): Record<string, { label: string; color: string }> {
  return {
    ...Object.fromEntries(seats.map((seat) => [seat.key, { label: seat.label, color: seat.color }])),
    user: { label: 'You', color: 'var(--color-user)' },
  };
}

export function formatDateLong(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}
