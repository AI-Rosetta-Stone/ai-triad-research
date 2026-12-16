import { describe, it, expect } from 'vitest';
import { roundHeadingMap } from './roundHeadingMap';

const t = (id: string, speaker: string, type = 'statement') => ({ id, type, speaker });
// Opening statements, then three rounds of acc/saf/skp (round starts: d1, d4, d7).
const transcript = [t('o1', 'acc', 'opening'), t('d1', 'acc'), t('d2', 'saf'), t('d3', 'skp'), t('d4', 'acc'), t('d5', 'saf'), t('d6', 'skp'), t('d7', 'acc'), t('d8', 'saf')];

describe('roundHeadingMap (t/2336)', () => {
  it('has no headings at all when no round has a stored title', () => {
    expect(roundHeadingMap(transcript, new Map()).size).toBe(0);
  });

  it('keys "Round N: Title" by each round\'s first entry, N as the outline counts them', () => {
    const m = roundHeadingMap(transcript, new Map([['d1', 'Who bears the cost'], ['d7', 'What is left']]));
    expect(m.get('d1')).toBe('Round 1: Who bears the cost');
    expect(m.get('d7')).toBe('Round 3: What is left');
  });

  it('an untitled round in a debate that has some titles shows "Round N" alone', () => {
    const m = roundHeadingMap(transcript, new Map([['d1', 'Who bears the cost']]));
    expect(m.get('d4')).toBe('Round 2');
  });

  it('only a round\'s first entry carries a heading', () => {
    const m = roundHeadingMap(transcript, new Map([['d1', 'x']]));
    expect([...m.keys()]).toEqual(['d1', 'd4', 'd7']);
  });

  it('ignores a title for an entry that does not start a round', () => {
    const m = roundHeadingMap(transcript, new Map([['d2', 'x']]));
    expect([...m.values()]).toEqual(['Round 1', 'Round 2', 'Round 3']);
  });
});
