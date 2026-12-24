// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2568 (tests only): pins for debateDetailShared.ts as it is on main: the phase, source-type and POVer label tables, the long
// date format, and debateOrigin's hand-off of a legacy sibling `inquiryJobId` to normalizeDebateOrigin.

import { describe, it, expect } from 'vitest';
import { POVER_INFO, normalizeDebateOrigin } from '@lib/debate/types';
import type { DebateSession } from '../../types/debate';
import { debateOrigin, PHASE_LABELS, SOURCE_TYPE_LABELS, povLabels, formatDateLong } from './debateDetailShared';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { topicSeats } from '../../topic/seats';

describe('debateDetailShared label tables (t/2568 pins)', () => {
  it('PHASE_LABELS', () => {
    expect(PHASE_LABELS).toEqual({
      setup: 'Setup',
      clarification: 'Awaiting input',
      'edit-claims': 'Editing',
      opening: 'Opening',
      debate: 'Active',
      closed: 'Closed',
      cancelled: 'Cancelled',
    });
  });

  it('SOURCE_TYPE_LABELS', () => {
    expect(SOURCE_TYPE_LABELS).toEqual({ topic: 'Topic', document: 'Document', url: 'Web URL', situations: 'Cross-cutting' });
  });

  it('povLabels on the AI topic: the three camps from POVER_INFO, and "You" in the user colour', () => {
    expect(povLabels(topicSeats(BUILTIN_AI_CONTEXT))).toEqual({
      accelerationist: { label: POVER_INFO.accelerationist.label, color: POVER_INFO.accelerationist.color },
      safetyist: { label: POVER_INFO.safetyist.label, color: POVER_INFO.safetyist.color },
      skeptic: { label: POVER_INFO.skeptic.label, color: POVER_INFO.skeptic.color },
      user: { label: 'You', color: 'var(--color-user)' },
    });
  });
});

describe('formatDateLong (t/2568 pins)', () => {
  it('is the local date with year, short month, day, and 2-digit hour and minute', () => {
    const iso = '2026-03-07T15:04:00Z';
    expect(formatDateLong(iso)).toBe(new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }));
    expect(formatDateLong(iso)).toContain('2026');
  });
});

describe('debateOrigin (t/2568 pins)', () => {
  it('passes the legacy sibling inquiryJobId with a string origin', () => {
    const legacy = { id: 'd1', origin: 'inquiry', inquiryJobId: 'job-42' } as unknown as DebateSession;
    expect(debateOrigin(legacy)).toEqual(normalizeDebateOrigin('inquiry' as never, 'job-42'));
    expect(debateOrigin(legacy)).not.toEqual(normalizeDebateOrigin('inquiry' as never, undefined));
  });

  it('a session with no origin normalizes like an absent origin', () => {
    const plain = { id: 'd2' } as unknown as DebateSession;
    expect(debateOrigin(plain)).toEqual(normalizeDebateOrigin(undefined as never, undefined));
  });
});
