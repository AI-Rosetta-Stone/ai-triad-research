// t/1343 gaps from Quality's mutation run on #6067 (p/413#10): each conjunct of isConcedeThenAttack, attackType
// only from attack edges, and the label and note wording as literal text (not the exported constants).

import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

vi.mock('../../utils/lineageMatcher', () => ({ extractLineageNames: () => [] }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));

import { isConcedeThenAttack, buildStatementHow, type StatementHowItem } from './statementHow';
import { StatementHowLayout } from './StatementHowLayout';

const a = (id: string): StatementHowItem => ({ id, text: '', kind: 'attacks' });
const s = (id: string): StatementHowItem => ({ id, text: '', kind: 'supports' });

describe('isConcedeThenAttack conjuncts (t/1343)', () => {
  it('true only for an attack right after a support from the same claim', () => {
    expect(isConcedeThenAttack([s('X'), a('X')], 1)).toBe(true);
  });
  it('false when the second card is a support (kind of the card itself)', () => {
    expect(isConcedeThenAttack([s('X'), s('X')], 1)).toBe(false);
  });
  it('false when the card before is an attack (kind of the card before)', () => {
    expect(isConcedeThenAttack([a('X'), a('X')], 1)).toBe(false);
  });
  it('false when the two cards come from different claims (same id)', () => {
    expect(isConcedeThenAttack([s('X'), a('Y')], 1)).toBe(false);
  });
  it('false for the first card (nothing before it)', () => {
    expect(isConcedeThenAttack([a('X')], 0)).toBe(false);
  });
});

function node(id: string, source: string, text: string) {
  return { id, text, source_entry_id: source, taxonomy_refs: [] } as never;
}
function edge(id: string, source: string, target: string, type: 'attacks' | 'supports', attack_type?: string) {
  return { id, source, target, type, weight: 0.7, ...(attack_type ? { attack_type } : {}) } as never;
}
const TRANSCRIPT = [
  { id: 'e1', type: 'statement', speaker: 'skeptic', content: 'a', metadata: {} },
  { id: 'e2', type: 'statement', speaker: 'safetyist', content: 'b' },
] as never[];

describe('attackType source (t/1343)', () => {
  it('is never taken from a supports edge, even when that edge carries attack_type', () => {
    const nodes = [node('AN-1', 'e1', 'Target'), node('AN-2', 'e2', 'Supporter')];
    const m = buildStatementHow(TRANSCRIPT[0], nodes, [edge('AE-1', 'AN-2', 'AN-1', 'supports', 'undermine')], TRANSCRIPT);
    expect(m.claims[0].supports[0].attackType).toBeUndefined();
  });
});

describe('Plan wording, literal (t/1343; Comp-Linguist p/415#2)', () => {
  const nodes = [
    node('AN-1', 'e1', 'Target'), node('AN-2', 'e2', 'Pair'), node('AN-3', 'e2', 'R'), node('AN-4', 'e2', 'M'),
  ];
  const edges = [
    edge('AE-1', 'AN-2', 'AN-1', 'supports'), edge('AE-2', 'AN-2', 'AN-1', 'attacks', 'undercut'),
    edge('AE-3', 'AN-3', 'AN-1', 'attacks', 'rebut'), edge('AE-4', 'AN-4', 'AN-1', 'attacks', 'undermine'),
  ];
  it('shows the three type tags with their glosses as explanations, and the order-free pair note, word for word', () => {
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={{ transcript: TRANSCRIPT, argument_network: { nodes, edges } } as never} />);
    const more = screen.queryByRole('button', { name: /^Show \d+ more$/ });
    if (more) fireEvent.click(more);
    // t/1361: the tag is the term; the gloss (Comp-Linguist p/415#2) is its explanation on hover, focus and tap.
    expect(screen.getByRole('button', { name: 'Rebuts' })).toHaveAccessibleDescription(
      'Rebuts: says the claim is false. The engine also records this type when it could not tell which kind of attack it was, so it can be a default.');
    expect(screen.getByRole('button', { name: 'Undercuts' })).toHaveAccessibleDescription(
      'Undercuts: says the reasons given do not lead to the claim. The claim itself could still be true.');
    expect(screen.getByRole('button', { name: 'Undermines' })).toHaveAccessibleDescription(
      'Undermines: doubts something the claim relies on.');
    expect(screen.getByText('This claim both supports and attacks the same claim.')).toBeTruthy();
    expect(screen.queryByText(/concedes/i)).toBeNull();
  });
});
