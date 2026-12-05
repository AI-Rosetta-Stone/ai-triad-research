// t/1189 (usability F2, Comp-Linguist t/1159#4): `interpretation_divergence` is the distance between the
// WORDING of the three perspectives' readings of a situation. It says nothing about whether they agree
// (similar wording can sit on opposed positions), so the screen never says consensus, agree or
// near-consensus. The raw number and "cosine distance" show in the Advanced view only.

export type WordingBand = 'different' | 'partly' | 'similar';

export interface WordingSimilarity {
  band: WordingBand;
  /** Short badge text. */
  label: string;
  /** One sentence for everyone. */
  note: string;
  /** The measurement, for the Advanced view only. */
  technical: string;
}

export const WORDING_TITLE = "How different the three perspectives' readings sound";

const NOTE_SUFFIX = ' Similar wording can still hide opposed positions.';

export function wordingSimilarity(div: number): WordingSimilarity {
  const technical = 'Mean pairwise cosine distance across the three perspectives’ interpretation embeddings (bands at 0.20 and 0.40).';
  if (div > 0.40) {
    return { band: 'different', label: 'Wording is different', note: 'The three perspectives word this situation very differently.' + NOTE_SUFFIX, technical };
  }
  if (div >= 0.20) {
    return { band: 'partly', label: 'Wording partly differs', note: 'The three perspectives word this situation partly alike and partly differently.' + NOTE_SUFFIX, technical };
  }
  return { band: 'similar', label: 'Wording is similar', note: 'The three perspectives word this situation in similar terms.' + NOTE_SUFFIX, technical };
}
