// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
// speakerLabel/speakerColor are exercised in ./speakerHelpers.test.ts, NOT here.
// They live in ./speakerHelpers (re-exported by ./utils); a test file that imports
// them alongside ./utils pulled a sibling's vi.mock('./utils') into its graph and,
// under CI's threads pool, resolved the re-exported speakerLabel to that mock's
// capitalizer (t/2256). Keeping them in a file whose graph never touches ./utils
// makes them immune, so this file imports only the non-speaker ./utils helpers.
import {
  STRENGTH_BAND,
  pctFmt,
  groundingLabel,
  countOccurrences,
  stripLeadingHeadings,
  fixMarkdownLinks,
  nodeIdToTab,
  getNodeLabel,
  getNodeWeight,
  modeOfTier,
  shownTier,
  resetRetiredTierWarning,
  META_TIERS,
  TIER_LABELS,
} from './utils';

// ── Mocks ────────────────────────────────────────────────────

const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));

vi.mock('@lib/debate/nodeIdUtils', () => ({
  nodePovFromId: (id: string) => {
    if (id.startsWith('acc-')) return 'accelerationist';
    if (id.startsWith('saf-')) return 'safetyist';
    if (id.startsWith('skp-')) return 'skeptic';
    if (id.startsWith('sit-')) return 'situations';
    return null;
  },
}));

vi.mock('@bridge', () => ({
  api: {
    focusNodeInMainWindow: vi.fn(),
    clipboardWriteText: vi.fn(),
    openExternal: vi.fn(),
  },
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: {
    getState: vi.fn(() => ({ policyRegistry: [], situations: { nodes: [] } })),
  },
}));

// t/4362: allNodesById resolves exact stored nodes across the full set (superseded included).
// Mocked independently of useTaxonomyStore's state shape so these tests stay focused on
// getNodeLabel/getNodeWeight's own branching, not on superseded.ts's internals (covered in
// hooks/useTaxonomyStore/superseded.test.ts).
const mockAllNodesById = vi.fn();
vi.mock('../../hooks/useTaxonomyStore/superseded', () => ({
  allNodesById: (...args: unknown[]) => mockAllNodesById(...args),
}));

// speakerLabel / speakerColor tests live in ./speakerHelpers.test.ts (t/2256).

// ── STRENGTH_BAND ────────────────────────────────────────────

describe('STRENGTH_BAND', () => {
  it('returns Strong for values >= 0.8', () => {
    expect(STRENGTH_BAND(0.8).label).toBe('Strong');
    expect(STRENGTH_BAND(1.0).label).toBe('Strong');
  });

  it('returns Moderate for values >= 0.5 and < 0.8', () => {
    expect(STRENGTH_BAND(0.5).label).toBe('Moderate');
    expect(STRENGTH_BAND(0.79).label).toBe('Moderate');
  });

  it('returns Weak for values >= 0.3 and < 0.5', () => {
    expect(STRENGTH_BAND(0.3).label).toBe('Weak');
    expect(STRENGTH_BAND(0.49).label).toBe('Weak');
  });

  it('returns Very Weak for values < 0.3', () => {
    expect(STRENGTH_BAND(0.0).label).toBe('Very Weak');
    expect(STRENGTH_BAND(0.29).label).toBe('Very Weak');
  });

  it('includes a color for each band', () => {
    expect(STRENGTH_BAND(0.9).color).toBeTruthy();
    expect(STRENGTH_BAND(0.6).color).toBeTruthy();
    expect(STRENGTH_BAND(0.4).color).toBeTruthy();
    expect(STRENGTH_BAND(0.1).color).toBeTruthy();
  });
});

// ── pctFmt ────────────────────────────────────────────────────

describe('pctFmt', () => {
  it('formats 0.5 as "50%"', () => {
    expect(pctFmt(0.5)).toBe('50%');
  });

  it('formats 1 as "100%"', () => {
    expect(pctFmt(1)).toBe('100%');
  });

  it('formats 0 as "0%"', () => {
    expect(pctFmt(0)).toBe('0%');
  });

  it('rounds to nearest integer', () => {
    expect(pctFmt(0.333)).toBe('33%');
    expect(pctFmt(0.666)).toBe('67%');
  });
});

// ── groundingLabel ───────────────────────────────────────────

describe('groundingLabel', () => {
  it('returns "Grounded" for values >= 0.65', () => {
    expect(groundingLabel(0.65)).toBe('Grounded');
    expect(groundingLabel(1.0)).toBe('Grounded');
  });

  it('returns "Reasoned" for values >= 0.35 and < 0.65', () => {
    expect(groundingLabel(0.35)).toBe('Reasoned');
    expect(groundingLabel(0.64)).toBe('Reasoned');
  });

  it('returns "Asserted" for values < 0.35', () => {
    expect(groundingLabel(0.0)).toBe('Asserted');
    expect(groundingLabel(0.34)).toBe('Asserted');
  });

  it('returns empty string for undefined', () => {
    expect(groundingLabel(undefined)).toBe('');
  });
});

// ── countOccurrences ─────────────────────────────────────────

describe('countOccurrences', () => {
  it('counts a single occurrence', () => {
    expect(countOccurrences('hello world', 'world')).toBe(1);
  });

  it('counts multiple occurrences', () => {
    expect(countOccurrences('the cat and the cat', 'cat')).toBe(2);
  });

  it('is case insensitive', () => {
    expect(countOccurrences('Hello HELLO hello', 'hello')).toBe(3);
  });

  it('returns 0 for empty query string', () => {
    expect(countOccurrences('some text', '')).toBe(0);
  });

  it('returns 0 when query is not found', () => {
    expect(countOccurrences('hello world', 'xyz')).toBe(0);
  });

  it('handles overlapping matches correctly (non-overlapping count)', () => {
    // 'aa' in 'aaaa' has 2 non-overlapping matches
    expect(countOccurrences('aaaa', 'aa')).toBe(2);
  });
});

// ── stripLeadingHeadings ─────────────────────────────────────

describe('stripLeadingHeadings', () => {
  it('removes a single # heading at the start', () => {
    const input = '# My Heading\nContent here';
    expect(stripLeadingHeadings(input)).toBe('Content here');
  });

  it('removes ## and ### headings at the start', () => {
    expect(stripLeadingHeadings('## Sub-heading\nContent')).toBe('Content');
    expect(stripLeadingHeadings('### Sub-sub-heading\nContent')).toBe('Content');
  });

  it('removes multiple consecutive leading headings', () => {
    const input = '# Title\n## Subtitle\nContent here';
    expect(stripLeadingHeadings(input)).toBe('Content here');
  });

  it('preserves content that does not start with a heading', () => {
    const input = 'Normal paragraph here';
    expect(stripLeadingHeadings(input)).toBe('Normal paragraph here');
  });

  it('preserves headings that appear after non-heading content', () => {
    const input = 'First paragraph\n# Heading later';
    expect(stripLeadingHeadings(input)).toBe('First paragraph\n# Heading later');
  });

  it('returns empty string when text is only headings', () => {
    expect(stripLeadingHeadings('# Heading\n')).toBe('');
  });
});

// ── fixMarkdownLinks ─────────────────────────────────────────

describe('fixMarkdownLinks', () => {
  it('t/1794: a link whose label holds another link keeps the inner link and drops the wrapper (the staging text)', () => {
    const input = 'research titled [2603.05175v1 (arXiv:[2603.05175v1 (arXiv:2603.05175v1)](https://arxiv.org/abs/2603.05175v1))](https://arxiv.org/abs/2603.05175v1), workable governance';
    expect(fixMarkdownLinks(input)).toBe('research titled [2603.05175v1 (arXiv:2603.05175v1)](https://arxiv.org/abs/2603.05175v1), workable governance');
  });
  it('t/1794: every wrapped citation in a text is flattened, not only the first, and one after a plain link', () => {
    const w = (n: string) => `[${n} (arXiv:[${n} (arXiv:${n})](https://arxiv.org/abs/${n}))](https://arxiv.org/abs/${n})`;
    const flat = (n: string) => `[${n} (arXiv:${n})](https://arxiv.org/abs/${n})`;
    expect(fixMarkdownLinks(`${w('2601.00001v1')} and also ${w('2602.00002v2')}, then ${w('2603.00003v3')}.`)).toBe(`${flat('2601.00001v1')} and also ${flat('2602.00002v2')}, then ${flat('2603.00003v3')}.`);
    expect(fixMarkdownLinks(`[plain](https://p.example/x) then ${w('2603.05175v1')}`)).toBe(`[plain](https://p.example/x) then ${flat('2603.05175v1')}`);
  });
  it('t/1794: more wrapped citations than the pass limit are all flattened in one pass (the global replace)', () => {
    const ids = ['2601.1', '2601.2', '2601.3', '2601.4', '2601.5', '2601.6', '2601.7'];
    const w = (n: string) => `[${n} (arXiv:[${n} (arXiv:${n})](https://arxiv.org/abs/${n}))](https://arxiv.org/abs/${n})`;
    const flat = (n: string) => `[${n} (arXiv:${n})](https://arxiv.org/abs/${n})`;
    expect(fixMarkdownLinks(ids.map(w).join(' '))).toBe(ids.map(flat).join(' '));
  });
  it('t/1794: a link wrapped twice or three times flattens to the innermost link (up to 5 levels)', () => {
    expect(fixMarkdownLinks('[x [y [z](https://z.example/1)](https://y.example/2)](https://x.example/3)')).toBe('[z](https://z.example/1)');
    expect(fixMarkdownLinks('[a [b [c [d](https://d.example/1)](https://c.example/2)](https://b.example/3)](https://a.example/4)')).toBe('[d](https://d.example/1)');
  });
  it('t/1794: two separate links on one line are not merged, and a plain link is untouched', () => {
    const input = 'See [A](https://a.example/x) and [B](https://b.example/y).';
    expect(fixMarkdownLinks(input)).toBe(input);
  });
  it('collapses whitespace/newlines within a link URL', () => {
    const input = '[Some text](https://example.com/\nlong/path)';
    const result = fixMarkdownLinks(input);
    expect(result).toBe('[Some text](https://example.com/long/path)');
  });

  it('leaves a clean link unchanged', () => {
    const input = '[Clean link](https://example.com/page)';
    expect(fixMarkdownLinks(input)).toBe(input);
  });

  it('repairs a DOI link by extracting the DOI from the link text', () => {
    const input = '[Some paper (doi: 10.1234/abc123)](https://broken.url)';
    const result = fixMarkdownLinks(input);
    expect(result).toContain('https://doi.org/10.1234/abc123');
  });

  it('cleans DOI parenthetical from link display text', () => {
    const input = '[AI Safety Paper (doi: 10.1234/abc)](https://broken.url)';
    const result = fixMarkdownLinks(input);
    // Display text should have the doi parenthetical stripped
    expect(result).toMatch(/^\[AI Safety Paper\]/);
  });

  it('handles multiple links in text', () => {
    const input = '[A](https://a.com) and [B](https://b.com/\npath)';
    const result = fixMarkdownLinks(input);
    expect(result).toBe('[A](https://a.com) and [B](https://b.com/path)');
  });
});

// ── nodeIdToTab ──────────────────────────────────────────────

describe('nodeIdToTab', () => {
  it('maps acc- prefix to accelerationist tab', () => {
    expect(nodeIdToTab('acc-beliefs-001').tab).toBe('accelerationist');
  });

  it('maps saf- prefix to safetyist tab', () => {
    expect(nodeIdToTab('saf-desires-001').tab).toBe('safetyist');
  });

  it('maps skp- prefix to skeptic tab', () => {
    expect(nodeIdToTab('skp-intentions-001').tab).toBe('skeptic');
  });

  it('maps sit- prefix to situations tab', () => {
    expect(nodeIdToTab('sit-001').tab).toBe('situations');
  });

  it('defaults unrecognized prefix to situations tab', () => {
    // nodePovFromId returns null for unknown → falls to default
    expect(nodeIdToTab('unknown-001').tab).toBe('situations');
  });

  it('includes a colorVar for known POV nodes', () => {
    const { colorVar } = nodeIdToTab('acc-beliefs-001');
    expect(colorVar).toBeTruthy();
    expect(colorVar).not.toBe('var(--text-muted)');
  });

  it('uses muted color for unrecognized nodes', () => {
    const { colorVar } = nodeIdToTab('unknown-001');
    expect(colorVar).toBe('var(--text-muted)');
  });
});

// ── getNodeLabel / getNodeWeight (t/4362) ─────────────────────
// A transcript may cite a node now held out of state.<pov>.nodes as superseded (t/4355 PR 1).
// Both readers must resolve it via allNodesById (the exact stored node, superseded included),
// not by searching state.<pov>.nodes directly.

describe('getNodeLabel', () => {
  it('resolves a live POV node via allNodesById', () => {
    mockAllNodesById.mockReturnValue(new Map([['acc-beliefs-001', { id: 'acc-beliefs-001', label: 'Live Node' }]]));
    expect(getNodeLabel('acc-beliefs-001')).toBe('Live Node');
  });

  it('resolves a superseded POV node — held out of state.<pov>.nodes but still in allNodesById', () => {
    mockAllNodesById.mockReturnValue(new Map([
      ['acc-beliefs-002', { id: 'acc-beliefs-002', label: 'Retired Node', superseded_by: 'acc-beliefs-001' }],
    ]));
    expect(getNodeLabel('acc-beliefs-002')).toBe('Retired Node');
  });

  it('falls back to the raw id when the node is unknown to allNodesById', () => {
    mockAllNodesById.mockReturnValue(new Map());
    expect(getNodeLabel('acc-beliefs-999')).toBe('acc-beliefs-999');
  });
});

describe('getNodeWeight', () => {
  it('resolves weight fields for a live POV node via allNodesById', () => {
    mockAllNodesById.mockReturnValue(new Map([
      ['saf-desires-001', { id: 'saf-desires-001', category: 'Desires', confidence: 0.8, priority: 2, operationality: 0.5 }],
    ]));
    expect(getNodeWeight('saf-desires-001')).toEqual({ category: 'Desires', confidence: 0.8, priority: 2, operationality: 0.5 });
  });

  it('resolves weight fields for a superseded POV node', () => {
    mockAllNodesById.mockReturnValue(new Map([
      ['skp-intentions-001', { id: 'skp-intentions-001', category: 'Intentions', confidence: 0.3, priority: 1, operationality: 0.2, superseded_by: 'skp-intentions-002' }],
    ]));
    expect(getNodeWeight('skp-intentions-001')).toEqual({ category: 'Intentions', confidence: 0.3, priority: 1, operationality: 0.2 });
  });

  it('returns null for a situations node (no weight fields)', () => {
    expect(getNodeWeight('sit-001')).toBeNull();
  });

  it('returns null when the node is unknown to allNodesById', () => {
    mockAllNodesById.mockReturnValue(new Map());
    expect(getNodeWeight('acc-beliefs-999')).toBeNull();
  });
});

// ── modeOfTier (t/4625) ────────────────────────────────────────
// AC4: a debate saved before this change has no 'why' tier anywhere in it. A statement whose
// display_tier is undefined, or a future/unrecognized tier string, must still classify cleanly
// (default to Text) rather than throw or mis-render.

describe('modeOfTier', () => {
  it('classifies the text tiers', () => {
    expect(modeOfTier('brief')).toBe('text');
    expect(modeOfTier('medium')).toBe('text');
    expect(modeOfTier('detailed')).toBe('text');
  });

  it('classifies the analysis (How) tiers', () => {
    expect(modeOfTier('reasoning')).toBe('analysis');
    expect(modeOfTier('claims')).toBe('analysis');
  });

  it('t/1321: lineage is a Why tier now (the Intellectual Lineage tab), not a How tier', () => {
    expect(modeOfTier('lineage')).toBe('why');
  });

  it('t/697: convergence is no longer a tier with a view or a label', () => {
    expect(META_TIERS.has('convergence')).toBe(false);
    expect(TIER_LABELS.convergence).toBeUndefined();
    expect(Object.values(TIER_LABELS)).not.toContain('Conv');
  });

  it('classifies why as its own mode, not analysis', () => {
    expect(modeOfTier('why')).toBe('why');
  });

  it('classifies terms (Vocabulary) under Why, so a saved terms override opens Why → Vocabulary', () => {
    expect(modeOfTier('terms')).toBe('why');
  });

  it('a pre-t/4625 saved debate (no why tier anywhere) still classifies every one of its known tiers correctly', () => {
    const oldSavedTiers = ['brief', 'medium', 'detailed', 'reasoning', 'claims', 'convergence'];
    for (const tier of oldSavedTiers) {
      expect(modeOfTier(tier)).not.toBe('why');
    }
  });

  it('defaults an unrecognized tier (e.g. undefined display_tier, or a future value this build predates) to text', () => {
    expect(modeOfTier('not-a-real-tier')).toBe('text');
    expect(modeOfTier('')).toBe('text');
  });
});

// ── shownTier (t/697) ──────────────────────────────────────────
describe('shownTier', () => {
  it('passes every live tier through unchanged', () => {
    for (const tier of ['brief', 'medium', 'detailed', 'reasoning', 'lineage', 'claims', 'why', 'terms']) {
      expect(shownTier(tier)).toBe(tier);
    }
  });

  it("maps a saved 'convergence' tier to reasoning and logs one WARN for the session, not one per call", () => {
    resetRetiredTierWarning();
    mockRecord.mockClear();
    expect(shownTier('convergence')).toBe('reasoning');
    expect(shownTier('convergence')).toBe('reasoning');
    expect(shownTier('convergence')).toBe('reasoning');
    const warns = mockRecord.mock.calls.filter(c => c[0]?.level === 'warn' && /convergence/i.test(c[0]?.message ?? ''));
    expect(warns).toHaveLength(1);
    expect(warns[0][0]).toMatchObject({ type: 'system.error', component: 'debate-workspace' });
  });
});

// ── t/701: statement density helpers ──────────────────────
import { lengthTier, kindLabel, roundedWordCount, splitTagline, firstSentence, leadSentences } from './utils';

describe('lengthTier (t/701 §2)', () => {
  it('maps medium to brief and passes every other tier through', () => {
    expect(lengthTier('medium')).toBe('brief');
    expect(['brief', 'detailed', 'reasoning', 'claims', 'why', 'terms', 'lineage'].map(lengthTier))
      .toEqual(['brief', 'detailed', 'reasoning', 'claims', 'why', 'terms', 'lineage']);
  });
});

describe('kindLabel (t/701 §5)', () => {
  it('gives the approved plain-language kinds', () => {
    expect(['opening', 'statement', 'question', 'intervention', 'reflection', 'answer', 'system'].map(kindLabel))
      .toEqual(['Opening statement', 'Response', 'Question', 'Intervention', 'Reflection', 'Answer', 'Note']);
  });
  it('shows an unknown type as itself', () => {
    expect(kindLabel('brand-new-type')).toBe('brand-new-type');
  });
});

describe('roundedWordCount (t/701 §3)', () => {
  it('rounds to the nearest 10', () => {
    const text = (n: number) => Array.from({ length: n }, () => 'w').join(' ');
    expect(roundedWordCount(text(184))).toBe(180);
    expect(roundedWordCount(text(185))).toBe(190);
    expect(roundedWordCount(text(4))).toBe(0);
    expect(roundedWordCount('  ')).toBe(0);
  });
});

describe('splitTagline (t/701 §7)', () => {
  it('splits a trailing Tagline off, inline or on its own line, with or without emphasis marks', () => {
    expect(splitTagline('Body text. Tagline: Habit, not proof.')).toEqual({ body: 'Body text.', tagline: 'Habit, not proof.' });
    expect(splitTagline('Body text.\n\n**Tagline:** Habit, not proof.\n')).toEqual({ body: 'Body text.', tagline: 'Habit, not proof.' });
    expect(splitTagline('Body text.\n*Tagline: Habit, not proof.*')).toEqual({ body: 'Body text.', tagline: 'Habit, not proof.' });
  });
  it('leaves text without a trailing tagline alone', () => {
    expect(splitTagline('No close here.')).toEqual({ body: 'No close here.', tagline: null });
    expect(splitTagline('Tagline: early.\nMore text after it.')).toEqual({ body: 'Tagline: early.\nMore text after it.', tagline: null });
    expect(splitTagline('Body. Tagline:   ')).toEqual({ body: 'Body. Tagline:   ', tagline: null });
  });
});

describe('firstSentence (t/701 §8)', () => {
  it('returns the first sentence, or the whole text when it has no sentence end', () => {
    expect(firstSentence('One claim here. And more.')).toBe('One claim here.');
    expect(firstSentence('## Heading\nIs it so? Yes.')).toBe('Is it so?');
    expect(firstSentence('no terminator')).toBe('no terminator');
  });
});

describe('leadSentences (t/1447)', () => {
  const o = { min: 2, max: 3, minWords: 30 };
  it("'Yes.' followed by more gives more than 'Yes.'", () => {
    expect(leadSentences('Yes. The audit regime works because it is cheap. It also scales.', o)).toBe('Yes. The audit regime works because it is cheap. It also scales.');
  });
  it('takes at least 2 sentences, stops once about 30 words are reached, and never takes more than 3', () => {
    const w = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
    expect(leadSentences(`${w(5)}. ${w(5)}. ${w(5)}. ${w(5)}.`, o)).toBe(`${w(5)}. ${w(5)}. ${w(5)}.`); // 3 max
    expect(leadSentences(`${w(20)}. ${w(20)}. ${w(20)}.`, o)).toBe(`${w(20)}. ${w(20)}.`); // 2 sentences, 40 words
  });
  it('a one-sentence statement gives that sentence; an unterminated tail counts; headings are dropped', () => {
    expect(leadSentences('Only one claim here.', o)).toBe('Only one claim here.');
    expect(leadSentences('no terminator at all', o)).toBe('no terminator at all');
    expect(leadSentences('## Heading\nIs it so? Yes it is.', o)).toBe('Is it so? Yes it is.');
    expect(leadSentences('', o)).toBe('');
  });
});
