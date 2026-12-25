// t/469: per-statement HOW (Layout A). The data model and the component, through the real render path.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';
import { renderWithTopic } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';

vi.mock('../../utils/lineageMatcher', () => ({ extractLineageNames: () => [] }));
vi.mock('./VocabularyPanel', () => ({
  VocabTermsView: () => <div data-testid="vocab" />,
  LineageTermsView: () => <div data-testid="lineage" />,
}));

import { StatementHowLayout } from './StatementHowLayout';
import { buildStatementHow, collapseItems } from './statementHow';
import { pairLabel, pairAriaLabel, PairLabel } from './StatementHowClaims';

const ENTRY = { id: 'e2', type: 'statement', speaker: 'skeptic', content: 'Body text.', metadata: {} } as never;

function node(id: string, source: string, text: string) {
  return { id, text, source_entry_id: source, taxonomy_refs: [] } as never;
}
function edge(source: string, target: string, type: 'attacks' | 'supports') {
  return { id: `AE-${source}-${target}`, source, target, type, weight: 1 } as never;
}

const CONVERGENCE = {
  entry_id: 'e2', round: 1, speaker: 'skeptic',
  move_polarity: { confrontational: 1, collaborative: 0, ratio: 1 },
  dialectical_engagement: { targeted: 1, standalone: 0, ratio: 1 },
  argument_redundancy: { avg_self_overlap: 0.2, max_self_overlap: 0.4 },
  dominant_counterargument: null,
  concession_opportunity: { strong_attacks_faced: 0, concession_used: false, outcome: 'none' },
  position_drift: { overlap_with_opening: 1, drift: 0 },
  crux_engagement_rate: { used_this_turn: false, cumulative_count: 0, cumulative_follow_through: 0 },
} as never;

const NODES = [
  node('AN-1', 'e2', 'Claim one'),
  node('AN-2', 'e2', 'Claim two'),
  node('AN-9', 'e1', 'Earlier attacker'),
  node('AN-10', 'e3', 'Attack A'), node('AN-11', 'e3', 'Attack B'), node('AN-12', 'e3', 'Attack C'), node('AN-13', 'e3', 'Attack D'),
];
const EDGES = [edge('AN-9', 'AN-1', 'attacks'), edge('AN-10', 'AN-2', 'attacks'), edge('AN-11', 'AN-2', 'attacks'), edge('AN-12', 'AN-2', 'attacks'), edge('AN-13', 'AN-2', 'attacks'), edge('AN-9', 'AN-2', 'supports')];

describe('collapseItems', () => {
  it('shows the first three and counts the rest', () => {
    expect(collapseItems([1, 2, 3, 4, 5])).toEqual({ shown: [1, 2, 3], hidden: 2 });
    expect(collapseItems([1, 2])).toEqual({ shown: [1, 2], hidden: 0 });
  });
});

describe('buildStatementHow', () => {
  it('counts a claim\'s incoming attacks and supports, and leaves absent fields empty', () => {
    const m = buildStatementHow(ENTRY, NODES, EDGES);
    expect(m.claims).toHaveLength(2);
    expect(m.claims[0].attacks.map(a => a.id)).toEqual(['AN-9']);
    expect(m.claims[1].attacks).toHaveLength(4);
    expect(m.claims[1].supports.map(s => s.id)).toEqual(['AN-9']);
    expect(m.attackCount).toBe(5);
    expect(m.supportCount).toBe(1);
    expect(m.focus).toBeUndefined();
    expect(m.moves).toEqual([]);
    expect(m.assumptions).toEqual([]);
    expect(m.anticipated).toEqual([]);
  });

  it('reads focus, moves, assumptions and anticipated responses from the statement\'s metadata', () => {
    const e = { ...ENTRY, metadata: {
      focus_point: 'Answer the audit point',
      move_types: [{ move: 'DISTINGUISH', target: 'AN-1', detail: 'Separate the cases' }, { move: 'BURDEN SHIFT' }],
      key_assumptions: [{ assumption: 'Audits can be staffed', if_wrong: 'Then pledges are unverifiable' }, { assumption: 'Labs stay in scope' }],
      anticipated_responses: ['Labs will argue X. I counter Y.'],
    } } as never;
    const m = buildStatementHow(e, NODES, EDGES);
    expect(m.focus).toBe('Answer the audit point');
    expect(m.moves[0]).toMatchObject({ move: 'DISTINGUISH', target: 'AN-1', detail: 'Separate the cases' });
    expect(m.moves[1].move).toBe('BURDEN SHIFT');
    expect(m.assumptions[0]).toEqual({ assumption: 'Audits can be staffed', if_wrong: 'Then pledges are unverifiable' });
    expect(m.assumptions[1].if_wrong).toBeUndefined();
    expect(m.anticipated).toEqual(['Labs will argue X. I counter Y.']);
  });
});

describe('StatementHowLayout', () => {
  beforeEach(() => vi.clearAllMocks());

  function renderHow(over: Record<string, unknown> = {}) {
    const props = { nodes: NODES, edges: EDGES, entry: ENTRY, ...over };
    return renderWithTopic(
      <StatementHowLayout
        entry={props.entry as never}
        debate={{ argument_network: { nodes: props.nodes as never, edges: props.edges as never } }}
      />,
    );
  }

  it('shows the counts line and the speaker eyebrow, with zero terms left out', () => {
    const { container } = renderHow();
    expect(container.querySelector('.claim-map-eyebrow')?.textContent).toBe('SKEPTIC · STATEMENT');
    expect(container.querySelector('.claim-map-counts')?.textContent).toBe('2 claims · 5 attacks · 1 support');
  });

  it('collapses a claim to three items, and Show N more reveals the rest', () => {
    renderHow();
    const c2 = screen.getByRole('group', { name: 'Attacks and supports on AN-2' });
    // 4 attacks + 1 support = 5 items; three shown, two behind the control.
    expect(within(c2).getAllByText(/ATTACKED BY/)).toHaveLength(3);
    expect(within(c2).queryByText(/SUPPORTED BY/)).toBeNull();
    const more = within(c2).getByRole('button', { name: 'Show 2 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(within(c2).queryByRole('button', { name: /Show/ })).toBeNull();
    expect(within(c2).getAllByText(/ATTACKED BY/)).toHaveLength(4);
    expect(within(c2).getByText(/^SUPPORTED BY/)).toBeTruthy();
  });

  it('shows the no-attack slot for a claim with no attacks or supports', () => {
    renderHow({ edges: [], nodes: [node('AN-1', 'e2', 'Lonely claim')] });
    const slot = screen.getByRole('group', { name: 'No attack mapped to AN-1' });
    // t/1326: the visible text carries no id; the id stays in the group's accessible name.
    expect(within(slot).getByText('No attack mapped')).toBeTruthy();
    expect(slot.textContent).not.toContain('AN-1');
  });

  it('hides the focus, moves, assumptions and responses when their fields are absent', () => {
    const { container } = renderHow();
    expect(screen.queryByText(/Focus:/)).toBeNull();
    expect(screen.queryByLabelText('Planned moves')).toBeNull();
    expect(container.querySelector('.claim-map-assumptions')).toBeNull();
    expect(screen.queryByText(/Anticipated responses/)).toBeNull();
  });

  it('shows Focus, moves with a linked claim, assumptions with If wrong, and anticipated responses when present', () => {
    const e = { ...ENTRY, metadata: {
      focus_point: 'Answer the audit point',
      move_types: [{ move: 'DISTINGUISH', target: 'AN-2', detail: 'Separate the cases' }],
      key_assumptions: [{ assumption: 'Audits can be staffed', if_wrong: 'Then pledges are unverifiable' }],
      anticipated_responses: ['Labs will argue X. I counter Y.'],
    } };
    const { container } = renderHow({ entry: e });
    expect(screen.getByText('Answer the audit point')).toBeTruthy();
    expect(screen.getByLabelText('Planned moves')).toBeTruthy();
    expect(screen.getByText('Separate the cases')).toBeTruthy();
    expect(screen.getByText('→ AN-2')).toBeTruthy();
    expect(screen.getByText('Audits can be staffed')).toBeTruthy();
    expect(screen.getByText('Then pledges are unverifiable', { exact: false })).toBeTruthy();
    expect(screen.getByText('Labs will argue X. I counter Y.')).toBeTruthy();
    expect(container.querySelector('.claim-map-assumptions')).not.toBeNull();
  });

  it('labels a move target with its camp, as on the claim cards; an id with no camp speaker stays as is (t/845 follow-up)', () => {
    const e = { ...ENTRY, metadata: { move_types: [
      { move: 'UNDERCUT', target: 'AN-17' }, { move: 'SPECIFY', target: 'AN-2' }, { move: 'CONCEDE', target: 'D-3' },
    ] } };
    const nodes = [...NODES, { ...(node('AN-17', 'e1', 'Opponent claim') as object), speaker: 'safetyist' }];
    renderHow({ entry: e, nodes });
    expect(screen.getByText('→ SAF-AN-17')).toBeTruthy();
    expect(screen.getByText('→ AN-2')).toBeTruthy(); // the fixture node has no speaker
    expect(screen.getByText('→ D-3')).toBeTruthy();
  });

  it('a move whose target is the string "none" shows no arrow', () => {
    const e = { ...ENTRY, metadata: { move_types: [{ move: 'DISTINGUISH', target: 'none' }, { move: 'SPECIFY', target: ' None ' }] } };
    renderHow({ entry: e });
    expect(screen.getByLabelText('Planned moves')).toBeTruthy();
    expect(screen.queryByText(/→/)).toBeNull();
  });

  it('keeps the empty-state copy when there is no argument network', () => {
    renderHow({ nodes: undefined, edges: undefined });
    expect(screen.getByText('No argument network yet')).toBeTruthy();
  });

  it('keeps the empty-state copy when this statement has no claims', () => {
    renderHow({ nodes: [node('AN-9', 'e1', 'Other statement')] });
    expect(screen.getByText('No claims extracted for this statement')).toBeTruthy();
  });



  it('shows no vocabulary terms in How (t/1318) and hides lineage when the statement names none', () => {
    const { container } = renderHow();
    expect(screen.queryByTestId('vocab')).toBeNull();
    expect(container.querySelector('[aria-label="Lineage"]')).toBeNull();
    expect(container.querySelector('[aria-label="Vocabulary and lineage"]')).toBeNull();
  });
});

describe('anchor chip (t/469, t/1327)', () => {
  it('opens the node popup from the claim anchor chip, and keeps it a keyboard button', async () => {
    const anchored = [{ id: 'AN-1', text: 'Claim one', source_entry_id: 'e2', taxonomy_refs: ['skp-beliefs-001'], claim_taxonomy_attribution: { primary_ref: 'skp-beliefs-001', attribution_confidence: 0.8 } }] as never;
    const { container } = renderWithTopic(<StatementHowLayout entry={ENTRY} debate={{ argument_network: { nodes: anchored, edges: [] } }} />);
    const chip = container.querySelector('.claim-map-anchor-chip') as HTMLElement;
    // t/2474: no label in the taxonomy -> the id with a visible "unknown node"; the id is also the tooltip.
    expect(chip.textContent).toBe('skp-beliefs-001 (unknown node)');
    expect(chip.getAttribute('title')).toBe('skp-beliefs-001');
    expect(chip.getAttribute('aria-label')).toBe('Open node: skp-beliefs-001 (unknown node)');
    expect(chip.getAttribute('aria-haspopup')).toBe('dialog');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('dialog').textContent).toContain('skp-beliefs-001');
    expect(container.querySelector('.tax-node-detail-wrapper')).toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('BDI anchor is the claim attribution, never the statement ref (t/989)', () => {
  const STATEMENT_REFS = ['skp-beliefs-001', 'skp-beliefs-002'];
  const an = (id: string, text: string, attribution?: object) =>
    ({ id, text, source_entry_id: 'e2', taxonomy_refs: STATEMENT_REFS, ...(attribution ? { claim_taxonomy_attribution: attribution } : {}) });
  const renderNodes = (nodes: object[]) =>
    renderWithTopic(<StatementHowLayout entry={ENTRY} debate={{ argument_network: { nodes: nodes as never, edges: [] } }} />);

  it('shows each claim its own primary_ref when the claims in one turn differ', () => {
    renderNodes([
      an('AN-1', 'Claim one', { primary_ref: 'skp-beliefs-007', attribution_confidence: 0.9 }),
      an('AN-2', 'Claim two', { primary_ref: 'skp-desires-003', attribution_confidence: 0.6 }),
    ]);
    expect(screen.getByRole('button', { name: /Open node: skp-beliefs-007/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Open node: skp-desires-003/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /skp-beliefs-001/ })).toBeNull(); // the shared statement ref is not shown
  });

  it.each([
    ['novel_argument', 'No BDI anchor: novel argument'],
    ['direction_mismatch', 'No BDI anchor: direction mismatch'],
    ['no_embedding', 'No BDI anchor: no embedding'],
  ])('shows a "no BDI anchor" chip with the reason for %s, not the statement ref', (reason, text) => {
    renderNodes([an('AN-1', 'Claim one', { primary_ref: null, attribution_confidence: 0, unattributed_reason: reason })]);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a claim with no attribution at all gets the chip too, with no fallback to taxonomy_refs[0]', () => {
    renderNodes([an('AN-1', 'Claim one')]);
    expect(screen.getByText('No BDI anchor: not attributed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'skp-beliefs-001' })).toBeNull();
  });
});

describe('planned moves show their detail (t/469 amendment)', () => {
  it('renders each move detail in full, beside its chip, with no convergence section', () => {
    const e = { ...ENTRY, metadata: { move_types: [{ move: 'BURDEN SHIFT', detail: 'Demand that opponents provide a viable rollback plan for capabilities that surpass verification.' }] } };
    const { container } = renderWithTopic(<StatementHowLayout entry={e as never} debate={{ argument_network: { nodes: NODES, edges: EDGES } }} />);
    expect(screen.getByText(/Demand that opponents provide a viable rollback plan/)).toBeTruthy();
    expect(container.querySelector('.sh-move-row .sh-move-detail')).not.toBeNull();
    expect(container.querySelector('[aria-label="Convergence"]')).toBeNull();
  });
});

describe('a planned move chip explains the move (human request)', () => {
  it('is a focusable button described by a plain sentence; an unknown move stays a plain chip', () => {
    const e = { ...ENTRY, metadata: { move_types: [{ move: 'BURDEN SHIFT', detail: 'd1' }, { move: 'MAKE-IT-UP', detail: 'd2' }] } };
    const { container } = renderWithTopic(<StatementHowLayout entry={e as never} debate={{ argument_network: { nodes: NODES, edges: EDGES } }} />);
    const chips = container.querySelectorAll('.sh-move-row .sh-move-chip');
    expect(chips[0].tagName).toBe('BUTTON');
    const desc = document.getElementById(chips[0].getAttribute('aria-describedby')!);
    expect(desc?.textContent).toMatch(/must prove their claim/);
    expect(chips[1].tagName).toBe('SPAN');
  });
});

describe('Plan and Claims tabs split the How layout (human request)', () => {
  const e = { ...ENTRY, metadata: { move_types: [{ move: 'DISTINGUISH', detail: 'd' }] } };
  const debate = { argument_network: { nodes: NODES, edges: EDGES } };
  it('the Plan part has the moves and no claim cards; the Claims part has the claim cards and no plan', () => {
    const plan = renderWithTopic(<StatementHowLayout part="plan" entry={e as never} debate={debate} />);
    expect(plan.container.querySelector('.sh-moves')).not.toBeNull();
    expect(plan.container.querySelector('.sh-claims')).toBeNull();
    plan.unmount();
    const claims = renderWithTopic(<StatementHowLayout part="claims" entry={e as never} debate={debate} />);
    expect(claims.container.querySelector('.sh-claims')).not.toBeNull();
    expect(claims.container.querySelector('.sh-moves')).toBeNull();
    expect(claims.container.querySelector('.sh-header')).toBeNull();
  });
});

describe('claim labels and attacker speaker (t/469 amendment, t/988)', () => {
  const atk = { id: 'AN-42', text: '', kind: 'attacks', speaker: 'safetyist' } as const;
  it('labels a card "ATTACKED BY <camp-prefixed id>": no claim id, no camp name (t/988)', () => {
    expect(pairLabel(atk, BUILTIN_AI_CONTEXT.camps)).toBe('ATTACKED BY SAF-AN-42');
    expect(pairLabel({ id: 'AN-39', text: '', kind: 'supports', speaker: 'skeptic' }, BUILTIN_AI_CONTEXT.camps)).toBe('SUPPORTED BY SKP-AN-39');
    expect(pairLabel({ id: 'AN-42', text: '', kind: 'attacks' }, BUILTIN_AI_CONTEXT.camps)).toBe('ATTACKED BY AN-42');
  });

  it('keeps the camp name in the accessible name', () => {
    expect(pairAriaLabel(atk, BUILTIN_AI_CONTEXT.camps)).toBe('Attacked by Safetyist, SAF-AN-42');
    expect(pairAriaLabel({ id: 'AN-1', text: '', kind: 'supports', speaker: 'accelerationist' }, BUILTIN_AI_CONTEXT.camps)).toBe('Supported by Accelerationist, ACC-AN-1');
    expect(pairAriaLabel({ id: 'AN-42', text: '', kind: 'supports' }, BUILTIN_AI_CONTEXT.camps)).toBe('Supported by AN-42');
  });

  it('colours the attacker id by camp; the visible text is aria-hidden and the full form is read instead (t/845, t/988)', () => {
    const { container } = renderWithTopic(<div><PairLabel item={atk} /></div>);
    const visible = container.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(visible.textContent).toBe(pairLabel(atk, BUILTIN_AI_CONTEXT.camps));
    const coloured = container.querySelectorAll('.pov-name');
    expect(coloured).toHaveLength(1);
    expect(coloured[0].className).toBe('pov-name sh-pair-id'); // sh-pair-id is white-space: nowrap, so the id never breaks at its hyphen
    expect((coloured[0] as HTMLElement).style.getPropertyValue('--camp-name')).toBe('var(--color-saf)');
    expect(coloured[0].textContent).toBe('SAF-AN-42');
    expect(container.querySelector('.sh-sr-only')?.textContent).toBe('Attacked by Safetyist, SAF-AN-42');
    const plain = renderWithTopic(<div><PairLabel item={{ id: 'AN-42', text: '', kind: 'supports' }} /></div>).container;
    expect(plain.querySelector('.pov-name')).toBeNull();
    expect(plain.querySelector('.sh-pair-id')?.textContent).toBe('AN-42');
    expect(plain.querySelector('[aria-hidden="true"]')?.textContent).toBe('SUPPORTED BY AN-42');
  });

  it('finds the speaker\'s camp by key, so a camp whose label differs from its key is still coloured (t/2838)', () => {
    const form = toPublicTopic(BUILTIN_AI_CONTEXT);
    const camps = form.camps.map(c => c.key === 'safetyist' ? { ...c, label: 'Precautionists' } : c);
    const topic = createPageTopicContext('renamed-camp', { ...form, camps });
    const { container } = renderWithTopic(<div><PairLabel item={atk} /></div>, topic);
    const el = container.querySelector('.pov-name') as HTMLElement;
    expect(el.textContent).toBe('SAF-AN-42');
    expect(el.style.getPropertyValue('--camp-name')).toBe('var(--color-saf)');
  });
});

describe('the Plan tab is never a bare header (t/1465)', () => {
  const nodes = [node('AN-1', 'e2', 'Claim one')];
  const debate = (n = nodes) => ({ transcript: [ENTRY], argument_network: { nodes: n, edges: [] } }) as never;

  it("a statement with no claims and no plan fields says 'No plan was recorded for this statement', not just the eyebrow", () => {
    const e = { ...(ENTRY as object), id: 'e9', metadata: {} };
    renderWithTopic(<StatementHowLayout part="plan" entry={e as never} debate={debate()} />); // the network has no claim for e9
    expect(screen.getByText('No plan was recorded for this statement')).toBeTruthy();
    expect(screen.queryByText(/STATEMENT$/)).toBeNull();
  });

  it("an opening with claims and no plan fields says 'No plan was recorded', not a bare header with the claims count (t/1629)", () => {
    const e = { ...(ENTRY as object), type: 'opening', metadata: { my_claims: [{ claim: 'Claim one' }] } }; // e2 owns the network's AN-1
    const { container } = renderWithTopic(<StatementHowLayout part="plan" entry={e as never} debate={debate()} />);
    expect(screen.getByText('No plan was recorded for this statement')).toBeTruthy();
    expect(container.querySelector('.sh-header')).toBeNull();
    expect(screen.queryByText(/STATEMENT$/)).toBeNull();
  });

  it('with claims and a plan field the plan still shows (the claims count is no longer what decides)', () => {
    const e = { ...(ENTRY as object), type: 'opening', metadata: { focus_point: 'Answer the audit point' } };
    renderWithTopic(<StatementHowLayout part="plan" entry={e as never} debate={debate()} />);
    expect(screen.getByText('Answer the audit point')).toBeTruthy();
    expect(screen.queryByText('No plan was recorded for this statement')).toBeNull();
  });

  it('the plan does not depend on the argument network: with no network the focus and moves still show', () => {
    const e = { ...(ENTRY as object), metadata: { focus_point: 'Answer the audit point', move_types: [{ move: 'DISTINGUISH', target: 'none' }] } };
    renderWithTopic(<StatementHowLayout part="plan" entry={e as never} debate={{ transcript: [e] } as never} />);
    expect(screen.queryByText('No argument network yet')).toBeNull();
    expect(screen.getByText('Answer the audit point')).toBeTruthy();
    expect(screen.getByLabelText('Planned moves')).toBeTruthy();
  });

  it('the Claims tab still says there is no network when there is none', () => {
    renderWithTopic(<StatementHowLayout part="claims" entry={ENTRY} debate={{ transcript: [ENTRY] } as never} />);
    expect(screen.getByText('No argument network yet')).toBeTruthy();
  });

  it('assumptions alone still show (no eyebrow-only header, no empty state)', () => {
    const e = { ...(ENTRY as object), id: 'e9', metadata: { key_assumptions: [{ assumption: 'Audits can be staffed' }] } };
    renderWithTopic(<StatementHowLayout part="plan" entry={e as never} debate={debate()} />);
    expect(screen.getByText('Audits can be staffed')).toBeTruthy();
    expect(screen.queryByText('No plan was recorded for this statement')).toBeNull();
  });

  it('anticipated responses alone still show (a plan with only responses is not empty)', () => {
    const e = { ...(ENTRY as object), id: 'e9', metadata: { anticipated_responses: ['Labs will argue X. I counter Y.'] } };
    renderWithTopic(<StatementHowLayout part="plan" entry={e as never} debate={debate()} />);
    expect(screen.getByText(/Labs will argue X/)).toBeTruthy();
    expect(screen.queryByText('No plan was recorded for this statement')).toBeNull();
  });
});
