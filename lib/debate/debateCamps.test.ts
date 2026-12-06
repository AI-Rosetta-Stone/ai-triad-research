import { describe, it, expect } from 'vitest';
import { campsFromTranscript, DEBATE_CAMP_ORDER } from './debateCamps.js';

const stmt = (speaker: unknown, type: unknown = 'statement') => ({ type, speaker, content: 'x' });

describe('campsFromTranscript (t/1310)', () => {
  it('three camps, in the fixed order whatever the speaking order', () => {
    expect(campsFromTranscript([stmt('skeptic'), stmt('accelerationist'), stmt('safetyist')])).toEqual(['acc', 'saf', 'skp']);
  });
  it('two camps', () => {
    expect(campsFromTranscript([stmt('safetyist'), stmt('accelerationist', 'opening')])).toEqual(['acc', 'saf']);
    expect(campsFromTranscript([stmt('skeptic'), stmt('safetyist')])).toEqual(['saf', 'skp']);
  });
  it('one camp, deduplicated', () => {
    expect(campsFromTranscript([stmt('skeptic'), stmt('skeptic'), stmt('skeptic', 'opening')])).toEqual(['skp']);
  });
  it('a moderator-only transcript gives []', () => {
    expect(campsFromTranscript([
      { type: 'moderator', speaker: 'moderator', content: 'x' },
      { type: 'system', speaker: 'system', content: 'x' },
      stmt('user'),
    ])).toEqual([]);
  });
  it('counts only statement and opening entries, even for a debater speaker id', () => {
    expect(campsFromTranscript([
      { type: 'moderator', speaker: 'accelerationist' },
      { type: 'system', speaker: 'safetyist' },
      { type: 'concluding', speaker: 'skeptic' },
      { type: 'synthesis', speaker: 'skeptic' },
    ])).toEqual([]);
  });
  it('maps legacy character names', () => {
    expect(campsFromTranscript([stmt('cassandra'), stmt('prometheus'), stmt('sentinel')])).toEqual(['acc', 'saf', 'skp']);
    expect(campsFromTranscript([stmt('prometheus'), stmt('accelerationist')])).toEqual(['acc']);
  });
  it('ignores an unknown speaker id, wrong case and a non-string speaker', () => {
    expect(campsFromTranscript([stmt('Skeptic'), stmt('nobody'), stmt(42), stmt(null), stmt(undefined), stmt('')])).toEqual([]);
  });
  // t/1345 (Quality, p/57#371): a one-element array coerces to its string as an object key, so without the
  // `typeof speaker !== 'string'` guard ['accelerationist'] (and the legacy ['prometheus']) would count as a camp.
  it('a speaker that is an array is ignored even when it coerces to a camp id', () => {
    expect(campsFromTranscript([stmt(['accelerationist']), stmt(['prometheus']), stmt(['safetyist'])])).toEqual([]);
  });
  it('garbage input gives [] and never throws', () => {
    for (const v of [undefined, null, 0, 'text', {}, { transcript: [] }, true]) expect(campsFromTranscript(v)).toEqual([]);
    expect(campsFromTranscript([null, undefined, 7, 'x', [], stmt('safetyist')])).toEqual(['saf']);
    expect(campsFromTranscript([])).toEqual([]);
  });
  it('returns a fresh array each call', () => {
    const a = campsFromTranscript([stmt('safetyist')]);
    a.push('acc');
    expect(campsFromTranscript([stmt('safetyist')])).toEqual(['saf']);
  });
  it('exports the fixed order', () => {
    expect([...DEBATE_CAMP_ORDER]).toEqual(['acc', 'saf', 'skp']);
  });
});
