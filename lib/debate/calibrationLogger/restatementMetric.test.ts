// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2345: the restatement rates reach the calibration data point (a measure only; nothing gates on them).
import { describe, it, expect } from 'vitest';
import type { DebateSession } from '../types.js';
import { extractCalibrationData } from './extract.js';

const session = (transcript: unknown[]): DebateSession => ({
  id: 'd', title: 't', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), phase: 'closed',
  topic: { original: 'AI policy', refined: null, final: 'AI policy' }, source_type: 'topic', source_ref: '', source_content: '',
  active_povers: ['safetyist', 'skeptic'], user_is_pover: false, transcript, context_summaries: [], debate_model: 'm',
}) as unknown as DebateSession;

describe('restatement rates in the calibration data point', () => {
  it('reports the cross-camp and unattributed rates per 100 sentences', () => {
    const dp = extractCalibrationData(session([
      { type: 'statement', speaker: 'safetyist', taxonomy_refs: [], content: 'An independent body with the power to stop the clock protects every camp from rushed deployment.' },
      { type: 'statement', speaker: 'skeptic', taxonomy_refs: [], content: 'Every camp is protected from rushed deployment by an independent body that can stop the clock.' },
    ]), 'local');
    expect(dp.cross_camp_restatement_rate).toBe(50);
    expect(dp.unattributed_restatement_rate).toBe(50);
  });
  it('is null when no camp sentence is long enough to count', () => {
    const dp = extractCalibrationData(session([{ type: 'statement', speaker: 'safetyist', taxonomy_refs: [], content: 'Short.' }]), 'local');
    expect(dp.cross_camp_restatement_rate).toBeNull();
    expect(dp.unattributed_restatement_rate).toBeNull();
  });
});

describe('the restatement marker on another topic (t/2879, TL review of #8351)', () => {
  // The second sentence says "users" but names no camp, so it is an unattributed restatement unless the reader's `user` seat is read as a camp name.
  const transcript = [
    { type: 'statement', speaker: 'grower', taxonomy_refs: [], content: 'Metered water pricing protects household users from shortages during long summer droughts.' },
    { type: 'statement', speaker: 'broker', taxonomy_refs: [], content: 'Household users are protected from long summer drought shortages by metered water pricing.' },
  ];
  const other = (active_povers: string[]) => ({ ...session(transcript), topic_id: 'orchard-trade', active_povers }) as unknown as DebateSession;

  it('a reader\'s user seat is not a camp name', () => {
    const dp = extractCalibrationData(other(['grower', 'broker', 'user']), 'local');
    expect(dp.unattributed_restatement_rate).toBe(50);
  });
  it('with no seated camps the rate is not a false 0', () => {
    expect(extractCalibrationData(other(['user']), 'local').unattributed_restatement_rate).toBe(50);
  });
  it('a seated camp name in the sentence attributes it', () => {
    const named = [transcript[0], { ...transcript[1], content: 'Like the grower, household users are protected from long summer drought shortages by metered water pricing.' }];
    const dp = extractCalibrationData({ ...other(['grower', 'broker']), transcript: named } as unknown as DebateSession, 'local');
    expect(dp.unattributed_restatement_rate).toBe(0);
  });
});
