// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1823 (docs/ux/debate-term-marks-everywhere.md §4, §5): every defined debate-glossary term is marked wherever debate prose shows.
// SURFACES pins the §4 surface list: a NEW PROSE SURFACE MUST ADD A ROW HERE (spec §4: "the surface list the build pins with a test").
// NOT_MARKED pins the §5 labels and controls where the term stays plain text. A mark is GlossaryTermView: a trigger button with
// aria-haspopup="dialog" whose accessible name is the term text.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HTMLAttributes, ReactElement, ReactNode } from 'react';

// ── Mocks (the union of what the components' own tests mock; react-markdown and remark-gfm stay real) ──

Element.prototype.scrollIntoView = vi.fn();

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const debateState = {
  activeDebate: null as null | { id: string; transcript: TranscriptEntry[]; speaker_models: Record<string, string> },
  responseLength: 'detailed',
  setEntryDisplayTier: vi.fn(),
  askQuestion: vi.fn(),
  debateGenerating: null,
  diagnosticsEnabled: false,
  toggleDiagnostics: vi.fn(),
  selectDiagEntry: vi.fn(),
  deleteTranscriptEntries: vi.fn(),
  setSelectedRef: vi.fn(),
};
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign(
    (selector: (s: typeof debateState) => unknown) => selector(debateState),
    { getState: () => debateState },
  ),
}));
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => false }));
vi.mock('../../hooks/useCommentStore', () => ({
  COMMENT_TYPE_META: {},
  useCommentStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      commentsFile: null,
      filters: { types: new Set(), authors: new Set(), searchText: '', showResolved: true },
      focusedCommentId: null, focusComment: vi.fn(), setSidebarOpen: vi.fn(), toggleSidebar: vi.fn(),
    };
    return selector ? selector(state) : state;
  },
}));
const taxonomyState = {
  accelerationist: { nodes: [] }, safetyist: { nodes: [] }, skeptic: { nodes: [] }, situations: { nodes: [] },
  policyRegistry: null, getLabelForId: () => '',
  lookupPinnedData: (id: string) => ({ type: 'pov' as const, pov: 'skeptic' as const, node: { id, label: 'Test Node', category: 'Beliefs', description: 'A description' } }),
};
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector(taxonomyState),
    { getState: () => taxonomyState },
  ),
}));
vi.mock('@bridge', () => ({
  api: { focusNodeInMainWindow: vi.fn(), clipboardWriteText: vi.fn(), openExternal: vi.fn(), loadTaxonomyFile: vi.fn(), getNodeSources: vi.fn() },
}));
vi.mock('./landOnStatement', () => ({ landOnStatement: vi.fn() }));
vi.mock('./ClaimsView', () => ({ ClaimsView: () => <div data-testid="claims-view" /> }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));
vi.mock('../../utils/vocabularyAnnotations', () => ({ getDebateMarkdownComponents: () => ({}) }));
// The lineage tab lists one item, named with the term and its alias, wherever the statement says it.
const LINEAGE = 'merged design or the merger';
vi.mock('../../utils/lineageMatcher', () => ({
  lineageMarkdownComponents: {},
  extractLineageNames: (content: string) => (content.toLowerCase().includes('merged design or the merger') ? ['merged design or the merger'] : []),
}));
vi.mock('../../data/lineageLookup', () => ({
  getLineageInfo: () => ({ summary: 'A lineage summary.' }),
  getAllLineages: () => ({}),
}));

import { GlossaryProvider } from './glossary/GlossaryContext';
import { GlossaryTermView } from './glossary/GlossaryTermView';
import { GLOSSARY_MATCH_CLASS } from './glossary/remarkGlossary';
import type { DebateGlossaryEntry } from './glossary/types';
import { StatementCard, FactCheckCard, HighlightedText } from './StatementCard';
import { StructuredBrief } from './StatementBrief';
import { BdiGroundingView } from './TaxonomyRefs';
import { StatementHowLayout } from './StatementHowLayout';
import { WhyTab, WhyContext } from './WhyTab';
import { FactCheckChecked, FactCheckPoints } from './FactCheckParts';
import { ConcludingSections } from './SynthesisSections';
import { LineageWhyView } from './LineageWhyView';
import { resetTurnCollapse } from './turnCollapse';
import { SynthesisPanelView, type PanelFind } from './SynthesisPanel';
import { synthesisFindOffsets } from './synthesisFind';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import type { WhyState } from './whyGrounding';
import type { TranscriptEntry } from '@lib/debate/types';
import { topicWrapper } from '../../topic/testing';
const TopicWrapper = topicWrapper();

// ── The glossary ─────────────────────────────────────────────

const DEF = 'A shared plan both camps accept.';
const entry = (over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-merged-design', term: 'merged design', aliases: ['the merger'], kind: 'text', definition: DEF,
  origin: 'ai', source_turns: [1], updated_at: '2026-12-07T00:00:00Z', ...over,
});
/** Prose with the term twice: once as the term, once as the alias. */
const TEXT = 'We keep the merged design because the merger holds.';
/** A mark's accessible name: the term or its alias. */
const MARK_NAME = /merged design|the merger/i;

function Wrap({ children }: { children: ReactNode }) {
  return <TopicWrapper><GlossaryProvider debateId="d1" generated={[entry()]} community={false}>{children}</GlossaryProvider></TopicWrapper>;
}

/** The markdown span for a glossary match, as StatementCard's RefLinkSpan turns it into the term mark (RefLinkSpan is not exported). */
function GlossarySpan({ node: _node, className, children, ...props }: HTMLAttributes<HTMLSpanElement> & { node?: unknown }) {
  const id = (props as { 'data-glossary-id'?: string })['data-glossary-id'];
  if (id && (className ?? '').split(/\s+/).includes(GLOSSARY_MATCH_CLASS)) return <GlossaryTermView entryId={id}>{children}</GlossaryTermView>;
  return <span className={className} {...props}>{children}</span>;
}

// ── Fixtures ─────────────────────────────────────────────────

function makeEntry(over: Partial<TranscriptEntry> = {}): TranscriptEntry {
  return { id: 'e1', timestamp: '2026-01-01T00:00:00Z', type: 'statement', speaker: 'accelerationist', content: 'One two three four five.', taxonomy_refs: [], display_tier: 'detailed', ...over };
}
/** Four turns: e1 starts collapsed (all but the 2 newest collapse above 3 turns), its claim the brief. */
function collapsedDebate(brief: string): TranscriptEntry[] {
  const transcript = [1, 2, 3, 4].map(k => makeEntry({ id: `e${k}`, content: `Turn ${k} body. More detail follows here.`, ...(k === 1 ? { summaries: { brief, medium: 'm' } } : {}) }));
  debateState.activeDebate = { id: 'd1', transcript, speaker_models: {} };
  return transcript;
}
/** Sets up the debate, then returns the collapsed e1 card. */
function collapsedTurn(brief: string): ReactElement {
  const [e1] = collapsedDebate(brief);
  return <StatementCard entry={e1} />;
}
function factCheckEntry(fc: Record<string, unknown>): TranscriptEntry {
  return { id: 'fc1', timestamp: '2026-01-01T00:00:00Z', type: 'fact-check', speaker: 'system', content: 'Fact Check body', taxonomy_refs: [], metadata: { fact_check: fc } };
}
const FC_BASE = { verdict: 'supported', explanation: 'Plain reasoning.', checked_text: 'x', finding: 'Accurate.', finding_points: [] as string[] };
/** The Report's synthesis panel (t/1823 part 2): one dispute whose question is `point`, and one open question `question`. */
const SYNTH_CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
function synthView(point = 'A plain dispute?', question = 'A plain open question?') {
  return buildSynthesisView({
    synthesis: {
      topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
      argument_map: [{ claim_id: 'C1', claimant: 'safetyist' }],
      areas_of_agreement: [],
      areas_of_disagreement: [{ point, type: 'VALUES', bdi_layer: 'desire', positions: [{ pover: 'safetyist', stance: 'Safe stance.' }] }],
      preferences: [{ conflict: point, prevails: 'C1', criterion: 'logical_validity', rationale: 'r' }],
      cruxes: [], unresolved_questions: [question],
    },
    debaters: SYNTH_CAMPS,
  });
}
function synthPanel(point?: string, question?: string, find?: PanelFind): ReactElement {
  return <SynthesisPanelView debateId="d1" view={synthView(point, question)} find={find} />;
}
/** An older fact check (first of four entries), so it renders collapsed: the finding line in the click-to-open header (t/1823). */
function collapsedFactCheck(finding: string): ReactElement {
  const fc = factCheckEntry({ ...FC_BASE, finding });
  const rest = [2, 3, 4].map(k => makeEntry({ id: `e${k}`, content: `Turn ${k} body. More detail follows here.` }));
  debateState.activeDebate = { id: 'd1', transcript: [fc, ...rest], speaker_models: {} };
  return <FactCheckCard entry={fc} />;
}

const HOW_ENTRY = (metadata: Record<string, unknown>) => ({ id: 'e2', type: 'statement', speaker: 'skeptic', content: 'Body text.', metadata }) as never;
const anNode = (id: string, source: string, text: string) => ({ id, text, source_entry_id: source, taxonomy_refs: [] });
const anEdge = (source: string, target: string, type: 'attacks' | 'supports') => ({ id: `AE-${source}-${target}`, source, target, type, weight: 1 });
function HowClaims({ claim = 'Claim one', attack = 'Attack text', support = 'Support text' }: { claim?: string; attack?: string; support?: string }) {
  const nodes = [anNode('AN-1', 'e2', claim), anNode('AN-9', 'e1', attack), anNode('AN-8', 'e1', support)];
  const edges = [anEdge('AN-9', 'AN-1', 'attacks'), anEdge('AN-8', 'AN-1', 'supports')];
  return <StatementHowLayout entry={HOW_ENTRY({})} debate={{ argument_network: { nodes: nodes as never, edges: edges as never } }} part="claims" />;
}
const howPlan = (metadata: Record<string, unknown>) => <StatementHowLayout entry={HOW_ENTRY(metadata)} debate={{ argument_network: { nodes: [], edges: [] } }} part="plan" />;

function whyState(label: string, relevance: string): WhyState {
  return {
    status: 'ready', total: 1, taxonomyLoaded: true,
    camps: [{ camp: { id: 'safetyist', label: 'Safetyist' }, nodes: [{ id: 'saf-desires-026', label, labelKnown: true, category: 'desires', refs: [{ entryId: 'e1', index: 1, speaker: 'safetyist', relevance }] }] }],
  };
}
/** The Why tab with its one row open (open rows are tab state; the row's toggle is pressed by the row's `open`). */
const whyTab = (label: string, relevance: string) => <WhyContext.Provider value={whyState(label, relevance)}><WhyTab id="why-h" debateId="d1" /></WhyContext.Provider>;

type User = ReturnType<typeof userEvent.setup>;

// ── §4: the surfaces that mark ───────────────────────────────

const SURFACES: {
  name: string; specRow: string; render: () => ReactElement;
  /** Shows the surface first when it sits behind a disclosure (Show details, a closed row). */
  open?: (user: User) => Promise<void>;
  /** Scopes the query when the host's own popup trigger also carries the term (the lineage name). */
  within?: string;
}[] = [
  { name: 'StructuredBrief claim', specRow: 'Brief: the structured claim', render: () => <StructuredBrief claim={TEXT} points={['A plain point.']} /> },
  { name: 'StructuredBrief points', specRow: 'Brief: the structured points', render: () => <StructuredBrief claim="A plain claim." points={['We keep the merged design.', 'Because the merger holds.']} /> },
  { name: 'StatementCard collapsed claim', specRow: "Transcript: the collapsed turn's claim line", render: () => collapsedTurn(TEXT) },
  { name: 'BdiGroundingView relevance', specRow: "A statement's Why tab: BDI grounding", render: () => <BdiGroundingView refs={[{ node_id: 'acc-beliefs-007', relevance: TEXT, relevance_score: 0.9 }]} /> },
  { name: 'StatementHowLayout focus', specRow: "A statement's How tab: plan", render: () => howPlan({ focus_point: TEXT }) },
  { name: 'StatementHowLayout move detail', specRow: "A statement's How tab: moves", render: () => howPlan({ move_types: [{ move: 'DISTINGUISH', detail: TEXT }] }) },
  { name: 'StatementHowLayout assumption', specRow: "A statement's How tab: assumptions", render: () => howPlan({ key_assumptions: [{ assumption: TEXT }] }) },
  { name: 'StatementHowLayout if_wrong', specRow: "A statement's How tab: assumptions", render: () => howPlan({ key_assumptions: [{ assumption: 'A plain assumption.', if_wrong: TEXT }] }) },
  { name: 'StatementHowLayout anticipated responses', specRow: "A statement's How tab: plan", render: () => howPlan({ anticipated_responses: [TEXT] }) },
  { name: 'ClaimRow claim point', specRow: "A statement's How tab: claims", render: () => <HowClaims claim={TEXT} /> },
  { name: 'ClaimRow attack text', specRow: "A statement's How tab: claims", render: () => <HowClaims attack={TEXT} /> },
  { name: 'ClaimRow support text', specRow: "A statement's How tab: claims", render: () => <HowClaims support={TEXT} /> },
  {
    name: 'WhyTab reference text', specRow: 'Report > Why (the reference text)', render: () => whyTab('A plain label', TEXT),
    open: async (user) => { await user.click(screen.getByRole('button', { name: /saf-desires-026/ })); },
  },
  { name: 'FactCheckChecked claim', specRow: 'Fact checks: the claim', render: () => <FactCheckChecked text={TEXT} /> },
  { name: 'FactCheckPoints points', specRow: 'Fact checks: the verdict text (points)', render: () => <FactCheckPoints points={['We keep the merged design.', 'Because the merger holds.']} limit={null} /> },
  { name: 'FactCheckPoints limit', specRow: 'Fact checks: the verdict text (limit)', render: () => <FactCheckPoints points={[]} limit={TEXT} /> },
  { name: 'Report: dispute question (What is disputed)', specRow: 'What is disputed: the dispute question', within: '.syn-dispute-text', render: () => synthPanel(TEXT) },
  { name: "Report: dispute tile's question (Conclusions)", specRow: "Conclusions: the dispute tiles' questions", within: '.syn-tile-body', render: () => synthPanel(TEXT) },
  { name: 'Report: open question text', specRow: 'Open questions (the question text)', within: '.syn-question-text', render: () => synthPanel(undefined, TEXT),
    open: async (user) => { await user.click(screen.getByRole('button', { name: /^Open questions/ })); } }, // t/2595: the section starts closed
  { name: 'FactCheckCard collapsed finding line',specRow: 'Fact checks: the verdict text (collapsed card)', render: () => collapsedFactCheck(TEXT) },
  { name: 'FactCheckCard finding',specRow: 'Fact checks: the verdict text (finding)', render: () => <FactCheckCard entry={factCheckEntry({ ...FC_BASE, finding: TEXT })} /> },
  {
    name: 'FactCheckReasoning (markdown)', specRow: 'Fact checks: the full reasoning', render: () => <FactCheckCard entry={factCheckEntry({ ...FC_BASE, explanation: TEXT })} />,
    open: async (user) => { await user.click(screen.getByRole('button', { name: 'Show details' })); },
  },
  { name: 'ConcludingSections (markdown)', specRow: 'The concluding sections of a synthesis', render: () => <ConcludingSections content={`## Summary\n${TEXT}`} mdComponents={{ span: GlossarySpan }} /> },
  { name: 'HighlightedText with no find', specRow: 'Transcript statements (the find-highlight path, no query)', render: () => <p><HighlightedText text={TEXT} query="" matchOffset={0} currentIndex={-1} glossary /></p> },
  {
    name: 'LineageWhyView matched phrase', specRow: "A statement's Why tab: the Lineage descriptions", within: '.debate-why-row-text',
    render: () => <LineageWhyView content="Our case rests on the merged design or the merger, as argued." />,
  },
];

// ── §5: labels and controls that stay plain ──────────────────

const NOT_MARKED: { name: string; specRow: string; render: () => ReactElement; open?: (user: User) => Promise<void>; selector: string }[] = [
  {
    name: 'WhyTab node label in the toggle button', specRow: 'Any text inside a <button>', selector: '.why-node-toggle .why-node-label',
    render: () => whyTab('merged design', 'A plain reason.'),
  },
  {
    name: 'fact-check verdict pill', specRow: 'Chips and verdict pills', selector: '.debate-fact-check-verdict',
    // An unknown verdict shows as its own upper-cased text, so the pill carries the term.
    render: () => <FactCheckCard entry={factCheckEntry({ ...FC_BASE, verdict: 'merged design' })} />,
  },
  {
    name: 'StatementHowLayout move chip', specRow: 'Chips and verdict pills', selector: '.sh-move-chip',
    render: () => howPlan({ move_types: [{ move: 'merged design', detail: 'A plain detail.' }] }),
  },
  {
    name: 'LineageWhyView lineage name in the trigger button', specRow: 'Any text inside a <button>', selector: '.lineage-why-trigger .debate-why-row-label',
    render: () => <LineageWhyView content="Our case rests on the merged design or the merger, as argued." />,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  resetTurnCollapse();
  debateState.activeDebate = null;
  if (!window.matchMedia) {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as typeof window.matchMedia;
  }
});

/** Every element that opens a dialog and is named by the term or its alias. */
function termMarks(scope: HTMLElement): HTMLElement[] {
  return within(scope).queryAllByRole('button', { name: MARK_NAME }).filter(b => b.getAttribute('aria-haspopup') === 'dialog');
}

describe('t/1823 §4: every prose surface marks the term', () => {
  it.each(SURFACES)('$name ($specRow): both occurrences are marks, and a mark opens the definition', async (row) => {
    const user = userEvent.setup();
    const { container } = render(<Wrap>{row.render()}</Wrap>);
    if (row.open) await row.open(user);
    const scope = row.within ? (container.querySelector(row.within) as HTMLElement) : container;
    expect(scope).not.toBeNull();
    const marks = termMarks(scope);
    expect(marks.map(m => m.textContent?.toLowerCase())).toEqual(['merged design', 'the merger']);
    await user.click(marks[0]);
    const dialog = await screen.findByRole('dialog', { name: /merged design/i });
    expect(dialog).toHaveTextContent(DEF);
  });
});

describe('t/1823 §5: labels and controls keep the term as plain text', () => {
  it.each(NOT_MARKED)('$name ($specRow)', async (row) => {
    const user = userEvent.setup();
    const { container } = render(<Wrap>{row.render()}</Wrap>);
    if (row.open) await row.open(user);
    const label = container.querySelector(row.selector) as HTMLElement | null;
    expect(label).not.toBeNull();
    expect(label!.textContent).toMatch(/merged design/i);
    // No mark inside the label, and the label is not itself inside a term mark. (A host trigger such as the lineage row's own popup
    // button carries aria-haspopup too; what §5 forbids is the term's own mark there.)
    expect(label!.querySelectorAll('[aria-haspopup="dialog"]')).toHaveLength(0);
    const host = label!.closest('[aria-haspopup="dialog"]');
    if (host) expect(host.classList.contains('glossary-term-trigger')).toBe(false);
  });
});

describe('t/1823 §6: the collapsed turn delegates its toggle', () => {
  it('a click on the mark opens the card and the turn stays collapsed; a click on the claim text expands it', async () => {
    const user = userEvent.setup();
    const { container } = render(<Wrap>{collapsedTurn(TEXT)}</Wrap>);
    const card = () => container.querySelector('[data-entry-id="e1"]') as HTMLElement;
    expect(card().classList.contains('debate-statement-collapsed')).toBe(true);
    const claim = card().querySelector('.debate-statement-collapsed-claim') as HTMLElement;
    await user.click(within(claim).getByRole('button', { name: /merged design/i }));
    expect(await screen.findByRole('dialog', { name: /merged design/i })).toHaveTextContent(DEF);
    expect(card().classList.contains('debate-statement-collapsed')).toBe(true);
    await user.keyboard('{Escape}');
    await user.click(claim);
    expect(card().classList.contains('debate-statement-collapsed')).toBe(false);
  });
});

describe('t/1823: a find match inside a marked term', () => {
  it('keeps both the find <mark> and the term mark, and the match count is unchanged', () => {
    const text = 'We keep the merged design; the merger holds; the merged design stays.';
    const find = (glossary: boolean) => render(<Wrap><p><HighlightedText text={text} query="merged design" matchOffset={0} currentIndex={0} glossary={glossary} /></p></Wrap>);
    const plain = find(false);
    const plainCount = plain.container.querySelectorAll('mark.debate-find-match').length;
    expect(plainCount).toBe(2);
    expect(termMarks(plain.container)).toHaveLength(0);
    plain.unmount();
    const { container } = find(true);
    const finds = Array.from(container.querySelectorAll('mark.debate-find-match'));
    expect(finds).toHaveLength(plainCount);
    for (const m of finds) expect(within(m as HTMLElement).getByRole('button', { name: /merged design/i }).getAttribute('aria-haspopup')).toBe('dialog');
    expect(termMarks(container).map(m => m.textContent)).toEqual(['merged design', 'the merger', 'merged design']);
  });
});

describe('t/1823 §6: the dispute row delegates its toggle', () => {
  const article = (c: HTMLElement) => c.querySelector('article[data-dispute="D1"]') as HTMLElement;
  const isOpen = (c: HTMLElement) => article(c).hasAttribute('data-open');
  const caret = (c: HTMLElement) => within(article(c)).getByRole('button', { name: /^(Expand|Collapse) D1$/ });
  // A panel with a single dispute opens it by default, so each test starts from the state it finds and checks the flip.
  it('the caret button is the control: named Expand D1 / Collapse D1 by state, aria-expanded, and the question is not inside it', async () => {
    const user = userEvent.setup();
    const { container } = render(<Wrap>{synthPanel(TEXT)}</Wrap>);
    const was = isOpen(container);
    const btn = caret(container);
    expect(btn).toHaveAccessibleName(was ? 'Collapse D1' : 'Expand D1');
    expect(btn.getAttribute('aria-expanded')).toBe(String(was));
    expect(btn.querySelector('.syn-dispute-text')).toBeNull();
    btn.focus();
    await user.keyboard('{Enter}');
    expect(isOpen(container)).toBe(!was);
    expect(caret(container)).toHaveAccessibleName(was ? 'Expand D1' : 'Collapse D1');
  });
  it('a click on a mark in the question opens the card and does not toggle; a click on the question text toggles', async () => {
    const user = userEvent.setup();
    const { container } = render(<Wrap>{synthPanel(TEXT)}</Wrap>);
    const was = isOpen(container);
    const text = article(container).querySelector('.syn-dispute-text') as HTMLElement;
    await user.click(within(text).getAllByRole('button', { name: /merged design/i })[0]);
    expect(await screen.findByRole('dialog', { name: /merged design/i })).toHaveTextContent(DEF);
    expect(isOpen(container)).toBe(was);
    await user.keyboard('{Escape}');
    await user.click(text);
    expect(isOpen(container)).toBe(!was);
  });
  it('a click that ends a text selection in the question does not toggle (TL amendment, t/1822#4)', async () => {
    const { container } = render(<Wrap>{synthPanel(TEXT)}</Wrap>);
    const was = isOpen(container);
    const text = article(container).querySelector('.syn-dispute-text') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(text);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    text.click();
    expect(isOpen(container)).toBe(was);
    window.getSelection()?.removeAllRanges();
    await userEvent.setup().click(text); // a plain click, with no selection, still toggles
    expect(isOpen(container)).toBe(!was);
  });
});

describe('t/1823 (DW main p/408#25): a find counts and highlights the dispute tile question', () => {
  it('the tile counts right after the crux line and before the dispute row, and its match is highlighted inside the tile', () => {
    const view = synthView(TEXT);
    const { offsets } = synthesisFindOffsets(view, 'merged design');
    expect(offsets.get('tile.D1')).toBe(0);
    expect(offsets.get('D1.point')).toBe(1);
    const find: PanelFind = { query: 'merged design', current: 0, offsets };
    const { container } = render(<Wrap>{synthPanel(TEXT, undefined, find)}</Wrap>);
    expect(container.querySelector('.syn-tile-body mark[data-find-index="0"]')?.textContent?.toLowerCase()).toBe('merged design');
    expect(container.querySelector('.syn-dispute-text mark[data-find-index="1"]')).not.toBeNull();
  });
});

describe('t/1823 (TL p/407#65): a click inside a pinned term card, drawn in a portal, never toggles the row behind it', () => {
  /** Clicks the card's text, then its close control, checking the row after EACH click (two toggles would cancel out). */
  async function clickInsideCard(user: ReturnType<typeof userEvent.setup>, unchanged: () => void) {
    const card = await screen.findByRole('dialog', { name: /merged design/i });
    expect(card.closest('article, [data-entry-id]')).toBeNull(); // the card is in the portal, outside the row's DOM
    await user.click(within(card).getByText(DEF)); // the card's text
    unchanged();
    await user.click(within(card).getByRole('button', { name: /close/i })); // its close control
    unchanged();
  }
  it('the dispute row stays as it was', async () => {
    const user = userEvent.setup();
    const { container } = render(<Wrap>{synthPanel(TEXT)}</Wrap>);
    const article = () => container.querySelector('article[data-dispute="D1"]') as HTMLElement;
    const was = article().hasAttribute('data-open');
    await user.click(within(article().querySelector('.syn-dispute-text') as HTMLElement).getAllByRole('button', { name: /merged design/i })[0]);
    await clickInsideCard(user, () => expect(article().hasAttribute('data-open')).toBe(was));
  });
  it('the collapsed turn stays collapsed', async () => {
    const user = userEvent.setup();
    const { container } = render(<Wrap>{collapsedTurn(TEXT)}</Wrap>);
    const card = () => container.querySelector('[data-entry-id="e1"]') as HTMLElement;
    const claim = card().querySelector('.debate-statement-collapsed-claim') as HTMLElement;
    await user.click(within(claim).getAllByRole('button', { name: /merged design/i })[0]);
    await clickInsideCard(user, () => expect(card().classList.contains('debate-statement-collapsed')).toBe(true));
  });
});
