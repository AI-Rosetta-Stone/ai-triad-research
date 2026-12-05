// @vitest-environment node
// t/1189: the situation wording-similarity text never claims agreement, and no user-facing source string
// says "near-consensus" or "camp verdict" (Comp-Linguist t/1159#4).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { wordingSimilarity } from './wordingSimilarity';

describe('wordingSimilarity', () => {
  it.each([[0.55, 'different', 'Wording is different'], [0.3, 'partly', 'Wording partly differs'], [0.1, 'similar', 'Wording is similar']])(
    'band for %s', (div, band, label) => {
      const r = wordingSimilarity(div);
      expect(r.band).toBe(band);
      expect(r.label).toBe(label);
    },
  );

  it('never says consensus, agree or disagree, in any band', () => {
    for (const div of [0.05, 0.3, 0.9]) {
      const r = wordingSimilarity(div);
      expect(`${r.label} ${r.note}`).not.toMatch(/consensus|\bagree|disagree/i);
    }
  });

  // Quality's survivor test: the band edges are 0.20 and 0.40; exactly 0.20 is 'partly', exactly 0.40 is still 'partly'.
  it.each([
    [0.1999, 'similar'], [0.2, 'partly'], [0.4, 'partly'], [0.4001, 'different'],
  ])('band edge at %s is %s', (div, band) => {
    expect(wordingSimilarity(div).band).toBe(band);
  });

  it('puts the hidden-opposition caveat on the similar and partly bands only', () => {
    expect(wordingSimilarity(0.1).note).toMatch(/hide opposed positions/);
    expect(wordingSimilarity(0.3).note).toMatch(/hide opposed positions/);
    expect(wordingSimilarity(0.9).note).not.toMatch(/hide opposed positions/);
  });

  it('keeps the measurement wording (cosine distance) in the technical line only', () => {
    const r = wordingSimilarity(0.3);
    expect(r.technical).toMatch(/cosine distance/);
    expect(`${r.label} ${r.note}`).not.toMatch(/cosine/i);
  });
});

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe('user strings (t/1189)', () => {
  it('no renderer source says near-consensus or camp verdict(s)', () => {
    const root = join(__dirname, '..', '..');
    const hits = sourceFiles(root).filter(f => /near-consensus|camp verdicts?/i.test(readFileSync(f, 'utf-8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')));
    expect(hits).toEqual([]);
  }, 60_000); // reads every renderer source file; slow when the whole suite runs in parallel
});
