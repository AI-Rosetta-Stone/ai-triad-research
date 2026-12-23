// t/3043: a How > Claims card whose claim restates another camp's view says so (wording: Design, p/14#766),
// so an attack by that camp's own author does not read as a mislabelled support.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

vi.mock('../../utils/lineageMatcher', () => ({ extractLineageNames: () => [] }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));

import { StatementHowLayout } from './StatementHowLayout';

const TRANSCRIPT = [
  { id: 'e1', type: 'statement', speaker: 'accelerationist', content: 'a', metadata: {} },
  { id: 'e2', type: 'statement', speaker: 'safetyist', content: 'b' },
] as never[];

function debateWith(extra: Record<string, unknown>) {
  const nodes = [
    { id: 'AN-1', text: 'Critics argue open models will flood elections', source_entry_id: 'e1', speaker: 'accelerationist', taxonomy_refs: [], ...extra },
    { id: 'AN-8', text: 'Provenance tools already exist', source_entry_id: 'e1', taxonomy_refs: [] },
    { id: 'AN-9', text: 'Deepfakes already flood elections', source_entry_id: 'e2', taxonomy_refs: [] },
  ];
  const edges = [{ id: 'AE-4', source: 'AN-9', target: 'AN-1', type: 'attacks', weight: 0.7 }];
  return { transcript: TRANSCRIPT, argument_network: { nodes, edges } } as never;
}

describe('How > Claims: a claim that restates another camp (t/3043)', () => {
  it('says "Retells the Safetyist view" in text and in the card name, even when attacked by that camp', () => {
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={debateWith({ steelman_of: 'safetyist', steelman_check: { verdict: 'faithful' } })} />);
    expect(screen.getByText('Retells the Safetyist view')).toBeTruthy();
    expect(document.querySelector('.claim-map-claim-card')?.getAttribute('aria-label')).toMatch(/AN-1, retells the Safetyist view$/);
  });

  it('an unchecked steelman also retells', () => {
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={debateWith({ steelman_of: 'safetyist' })} />);
    expect(screen.getByText('Retells the Safetyist view')).toBeTruthy();
  });

  it('says "Misstates" when the check found it diverges', () => {
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={debateWith({ steelman_of: 'safetyist', steelman_check: { verdict: 'diverges' } })} />);
    expect(screen.getByText('Misstates the Safetyist view')).toBeTruthy();
    expect(screen.queryByText(/Retells/)).toBeNull();
  });

  it('a normal claim, or an unusable steelman_of, is unchanged', () => {
    for (const extra of [{}, { steelman_of: 'AN-5' }, { steelman_of: 'accelerationist' }]) {
      const { unmount } = render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={debateWith(extra)} />);
      expect(screen.queryByText(/Retells|Misstates/)).toBeNull();
      expect(document.querySelector('.claim-map-claim-card')?.hasAttribute('aria-label')).toBe(false);
      unmount();
    }
  });
});
