// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2880: text built for another topic names seats from that topic, even when a pack camp's key matches a built-in camp.
import { describe, it, expect } from 'vitest';
import { formatRecentTranscript } from './helpers.js';
import { narrativeBlockForDebater } from './narrativeVoicing.js';
import { runModeratorSelection, type ModeratorSelectionCallbacks, type ModeratorSelectionInput } from './orchestration.js';
import type { CampSlice } from './campSlice.js';
import type { PovInfo } from './types.js';
import { otherDebaters } from './prompts/shared-helpers.js';
import { normalizeSpeakerNames } from './turnPipeline/repair.js';
import type { TranscriptEntry, CampNarrative } from './types.js';

const PACK = {
  id: 'water-rights',
  campKeys: ['skeptic', 'safetyist'],
  camps: [{ key: 'skeptic', label: 'Irrigator' }, { key: 'safetyist', label: 'Conservationist' }],
} as unknown as CampSlice;

const transcript = [
  { id: 'e1', timestamp: 't', type: 'statement', speaker: 'skeptic', content: 'Allocations should follow need.', taxonomy_refs: [] },
] as unknown as TranscriptEntry[];

describe('seat names under another topic', () => {
  it('in the recent transcript', () => {
    const text = formatRecentTranscript(transcript, PACK);
    expect(text).toContain('Irrigator: Allocations should follow need.');
    expect(text).not.toContain('Skeptic');
  });

  it("in a debater's narrative voicing block", () => {
    const narratives = [
      { speaker: 'skeptic', narrative: 'We farmed this valley first.' },
      { speaker: 'safetyist', narrative: 'The river was here before us.' },
    ] as unknown as CampNarrative[];
    const block = narrativeBlockForDebater(narratives, 'safetyist', PACK);
    expect(block).toContain('Irrigator');
    expect(block).not.toContain('Skeptic');
  });

  it("in the moderator's recent exchange", async () => {
    const prompts: string[] = [];
    const callbacks = {
      generate: async (prompt: string) => { prompts.push(prompt); return '{}'; },
      addEntry: () => 'x',
      progress: () => {},
      warn: () => {},
      formatEdgeContext: () => ({ text: '', edges_used: [] }),
    } as unknown as ModeratorSelectionCallbacks;
    const input = {
      camps: PACK,
      round: 3,
      phase: 'argumentation',
      activePovers: ['skeptic', 'safetyist'],
      totalRounds: 10,
      model: 'test-model',
      transcript,
      poverInfo: { skeptic: { label: 'Irrigator', pov: 'skeptic' }, safetyist: { label: 'Conservationist', pov: 'safetyist' } },
    } as unknown as ModeratorSelectionInput;
    await runModeratorSelection(input, callbacks);
    expect(prompts[0]).toContain('Irrigator: Allocations should follow need.');
  });
});

describe('the "You are debating" list under another topic', () => {
  const soul = { label: 'Conservationist', pov: 'safetyist', personality: 'patient', voice: { disposition: 'Patient — long view' } } as unknown as PovInfo;

  it('names the seated opponents, and no AI camp', () => {
    expect(otherDebaters('Irrigator', PACK, { safetyist: soul })).toBe('You are debating:\n- Conservationist, representing the safetyist perspective (Patient)');
  });

  it("falls back to the topic's other camps when no souls are given", () => {
    expect(otherDebaters('Irrigator', PACK)).toBe('You are debating:\n- Conservationist, representing the safetyist perspective');
  });
});

describe('repair hints under another topic (t/2880)', () => {
  it("names a seat by the topic's label, not the AI camp's", () => {
    expect(normalizeSpeakerNames('The skeptic ignored safetyist data.', PACK)).toBe('The Irrigator ignored Conservationist data.');
  });
});
