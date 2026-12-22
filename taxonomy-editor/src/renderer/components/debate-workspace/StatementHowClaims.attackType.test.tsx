// t/1343: How > Plan shows the attack type on 'Attacked by' cards, and a note where one claim both supports and
// attacks the same target (t/1342: intended by the engine). Both cards stay; they sit together, support first.

import { describe, it, expect, vi } from 'vitest';
import { screen, within, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

vi.mock('../../utils/lineageMatcher', () => ({ extractLineageNames: () => [] }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));

import { StatementHowLayout } from './StatementHowLayout';
import { orderItems, isConcedeThenAttack, buildStatementHow } from './statementHow';
import { ATTACK_TYPE_LABEL, ATTACK_TYPE_EXPLANATION, CONCEDE_THEN_ATTACK_NOTE } from './StatementHowClaims';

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
const NODES = [
  node('AN-27', 'e1', 'Target claim'),
  node('AN-31', 'e2', 'Concede and pivot'),
  node('AN-32', 'e2', 'Plain attacker'),
  node('AN-33', 'e2', 'Attacker with no type'),
];
const EDGES = [
  edge('AE-36', 'AN-31', 'AN-27', 'supports'),
  edge('AE-37', 'AN-31', 'AN-27', 'attacks', 'undercut'),
  edge('AE-40', 'AN-32', 'AN-27', 'attacks', 'rebut'),
  edge('AE-41', 'AN-33', 'AN-27', 'attacks'),
];
const DEBATE = { transcript: TRANSCRIPT, argument_network: { nodes: NODES, edges: EDGES } } as never;

describe('statementHow (t/1343)', () => {
  it('carries attack_type on attacks only, and leaves it out when the edge has none', () => {
    const m = buildStatementHow(TRANSCRIPT[0], NODES, EDGES, TRANSCRIPT);
    const c = m.claims[0];
    expect(c.attacks.map(a => a.attackType)).toEqual(['undercut', 'rebut', undefined]);
    expect(c.supports[0].attackType).toBeUndefined();
  });

  it('orders a support-and-attack pair together, support first, where the attack stands', () => {
    const a = (id: string) => ({ id, text: '', kind: 'attacks' as const });
    const s = (id: string) => ({ id, text: '', kind: 'supports' as const });
    const out = orderItems([a('X'), a('Y')], [s('Z'), s('Y')]);
    expect(out.map(i => `${i.kind[0]}${i.id}`)).toEqual(['aX', 'sY', 'aY', 'sZ']);
    expect(out.map((_, i) => isConcedeThenAttack(out, i))).toEqual([false, false, true, false]);
  });
});

describe('How > Plan cards (t/1343)', () => {
  it('shows the attack type in plain words, and no label when the edge has none', () => {
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={DEBATE} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more' }));
    expect(screen.getByText(ATTACK_TYPE_LABEL.undercut)).toBeTruthy();
    expect(screen.getByText(ATTACK_TYPE_LABEL.rebut)).toBeTruthy();
    expect(screen.queryByText(ATTACK_TYPE_LABEL.undermine)).toBeNull();
    // Three attack cards, two type labels.
    expect(document.querySelectorAll('.claim-map-attack-card')).toHaveLength(3);
    expect(document.querySelectorAll('.sh-attack-type')).toHaveLength(2);
  });

  it('every tag on an attack card explains itself on tap: the type tag and the verdict pill (t/1361)', () => {
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={DEBATE} />);
    const tag = screen.getAllByRole('button', { name: ATTACK_TYPE_LABEL.undercut })[0];
    expect(tag).toHaveAccessibleDescription(ATTACK_TYPE_EXPLANATION.undercut);
    fireEvent.click(tag);
    expect(document.querySelector('.attack-status-card')?.textContent).toBe(ATTACK_TYPE_EXPLANATION.undercut);
    fireEvent.mouseDown(document.body);
    expect(document.querySelector('.attack-status-card')).toBeNull();
    const card = tag.closest('.claim-map-attack-card') as HTMLElement;
    expect(within(card).getByRole('button', { name: 'Unverified' })).toBeTruthy();
  });

  it('keeps both cards of a pair, next to each other, with one note under them; no duplicate-key warning', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<StatementHowLayout entry={TRANSCRIPT[0]} debate={DEBATE} />);
    const col = screen.getByRole('group', { name: /Attacks and supports on/ });
    const cards = [...col.querySelectorAll('.claim-map-attack-card, .sh-support-card, .sh-pair-note')];
    const kinds = cards.map(c => c.className.includes('sh-support-card') ? 'S' : c.className.includes('sh-pair-note') ? 'N' : 'A');
    expect(kinds.slice(0, 3)).toEqual(['S', 'A', 'N']);
    expect(within(col).getAllByText(CONCEDE_THEN_ATTACK_NOTE)).toHaveLength(1);
    expect(err.mock.calls.some(c => String(c[0]).includes('same key'))).toBe(false);
    err.mockRestore();
  });
});
