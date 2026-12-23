// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2880: concession entries name the seats of the debate's own topic.
import { describe, it, expect } from 'vitest';
import { extractConcessions } from './concessionTracker.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';
import type { DebateSession } from './types.js';

const conceded = 'The other side is right that the cost falls on small users.';
const session = {
  commitments: { skeptic: { asserted: [], conceded: [conceded], challenged: [] } },
  transcript: [{ speaker: 'skeptic', addressing: 'safetyist', content: conceded }],
} as unknown as DebateSession;

describe('extractConcessions', () => {
  it('uses the built-in labels for the AI topic', () => {
    expect(extractConcessions(session, BUILTIN_AI_CONTEXT)[0]).toMatchObject({ speaker: 'Skeptic', conceded_to: 'Safetyist' });
  });

  it("labels a pack camp from its pack, even when its key matches a built-in camp", () => {
    const pack = { id: 'water-rights', campKeys: ['skeptic', 'safetyist'], camps: [{ key: 'skeptic', label: 'Irrigator' }, { key: 'safetyist', label: 'Conservationist' }] } as unknown as CampSlice;
    expect(extractConcessions(session, pack)[0]).toMatchObject({ speaker: 'Irrigator', conceded_to: 'Conservationist' });
  });
});
