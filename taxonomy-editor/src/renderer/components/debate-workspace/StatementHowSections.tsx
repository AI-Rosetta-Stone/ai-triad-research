// t/469: the lineage section of the per-statement HOW. It hides when empty.
// There is no Convergence view: not in the HOW body, not per statement (t/643) and not in the global control (t/697).
// t/1318: the vocabulary terms are not shown in How; they live in the Why view's Vocabulary tab (t/1317).

import type { TranscriptEntry } from '../../types/debate';
import { extractLineageNames } from '../../utils/lineageMatcher';
import { LineageTermsView } from './VocabularyPanel';

/** Lineage cards, or nothing when the statement names no lineage. */
export function HowLineage({ entry }: { entry: TranscriptEntry }) {
  if (extractLineageNames(entry.content).length === 0) return null;
  return (
    <section className="sh-section" aria-label="Lineage">
      <LineageTermsView content={entry.content} />
    </section>
  );
}
