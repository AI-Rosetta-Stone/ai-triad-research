import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DictionaryLoader } from '../loader';
import { renderDisplay, reverseRender, buildReverseMap } from '../render';
import { parseQuotationMarkers, isInsideQuotation, stripQuotationMarkers } from '../quotation';
import { lintDictionary } from '../lint';
import type { StandardizedTerm, ColloquialTerm } from '../types';

// ── Test data ───────────────────────────────────────────

const FIXTURES_DIR = path.resolve(__dirname);
const RENDER_FIXTURES = path.join(FIXTURES_DIR, 'render_fixtures');
const QUOTATION_FIXTURES = path.join(FIXTURES_DIR, 'quotation_fixtures');

const TEST_DISPLAY_MAP = new Map<string, string>([
  ['safety_alignment', 'alignment (safety)'],
  ['commercial_alignment', 'alignment (commercial)'],
  ['alignment_compliance', 'compliance alignment'],
]);

// ── Helper to load fixture pairs ────────────────────────

function loadFixturePairs(dir: string): Array<{ name: string; input: string; expected: string }> {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.input.md'));
  return files.map((f) => {
    const name = f.replace('.input.md', '');
    const input = fs.readFileSync(path.join(dir, f), 'utf-8');
    const expectedFile = f.replace('.input.md', '.expected.md');
    const expected = fs.readFileSync(path.join(dir, expectedFile), 'utf-8');
    return { name, input, expected };
  });
}

// ── Renderer tests ──────────────────────────────────────

describe('renderDisplay', () => {
  it('returns input unchanged when display map is empty', () => {
    const result = renderDisplay('safety_alignment test', new Map());
    expect(result.rendered).toBe('safety_alignment test');
    expect(result.render_log).toEqual([]);
  });

  const renderFixtures = loadFixturePairs(RENDER_FIXTURES);
  for (const fixture of renderFixtures) {
    it(`fixture: ${fixture.name}`, () => {
      const result = renderDisplay(fixture.input, TEST_DISPLAY_MAP);
      expect(result.rendered).toBe(fixture.expected);
    });
  }

  it('records render log entries for each substitution', () => {
    const result = renderDisplay('The safety_alignment concept.', TEST_DISPLAY_MAP);
    expect(result.render_log).toHaveLength(1);
    expect(result.render_log[0].canonical_form).toBe('safety_alignment');
    expect(result.render_log[0].display_form).toBe('alignment (safety)');
    expect(result.render_log[0].context).toBe('prose');
  });

  it('does not match unregistered canonical forms', () => {
    const result = renderDisplay('unregistered_term here', TEST_DISPLAY_MAP);
    expect(result.rendered).toBe('unregistered_term here');
    expect(result.render_log).toHaveLength(0);
  });
});

// ── Reverse renderer tests ──────────────────────────────

describe('reverseRender', () => {
  it('converts display forms back to canonical forms', () => {
    const reverseMap = buildReverseMap(TEST_DISPLAY_MAP);
    const result = reverseRender('The alignment (safety) concept.', reverseMap);
    expect(result.rendered).toBe('The safety_alignment concept.');
  });

  it('handles multiple display forms', () => {
    const reverseMap = buildReverseMap(TEST_DISPLAY_MAP);
    const result = reverseRender(
      'Both alignment (safety) and alignment (commercial) matter.',
      reverseMap,
    );
    expect(result.rendered).toBe('Both safety_alignment and commercial_alignment matter.');
  });
});

// ── Quotation parser tests ──────────────────────────────

describe('parseQuotationMarkers', () => {
  it('returns empty spans for text without markers', () => {
    const result = parseQuotationMarkers('Plain text without markers');
    expect(result.spans).toHaveLength(0);
    expect(result.errors).toHaveLength(0);
  });

  it('parses a single quotation span', () => {
    const input = '<q canonical-bypass>quoted text</q>';
    const result = parseQuotationMarkers(input);
    expect(result.spans).toHaveLength(1);
    expect(result.spans[0].start).toBe(0);
    expect(result.spans[0].end).toBe(input.length);
    expect(result.spans[0].depth).toBe(1);
    expect(result.errors).toHaveLength(0);
  });

  it('parses nested quotation spans', () => {
    const input = '<q canonical-bypass>outer <q canonical-bypass>inner</q> outer</q>';
    const result = parseQuotationMarkers(input);
    expect(result.spans).toHaveLength(2);
    expect(result.errors).toHaveLength(0);
  });

  it('reports error for unmatched closing tag', () => {
    const result = parseQuotationMarkers('text </q> more');
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toContain('without matching opening');
  });

  it('reports error for unmatched opening tag', () => {
    const result = parseQuotationMarkers('<q canonical-bypass>unclosed text');
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].message).toContain('without matching');
  });
});

describe('isInsideQuotation', () => {
  it('returns true for offset inside quotation content', () => {
    const input = '<q canonical-bypass>quoted</q>';
    const { spans } = parseQuotationMarkers(input);
    expect(isInsideQuotation(20, spans)).toBe(true);
  });

  it('returns false for offset outside quotation', () => {
    const input = 'before <q canonical-bypass>quoted</q> after';
    const { spans } = parseQuotationMarkers(input);
    expect(isInsideQuotation(0, spans)).toBe(false);
  });
});

describe('stripQuotationMarkers', () => {
  it('removes all quotation markers', () => {
    const input = '<q canonical-bypass>text</q>';
    expect(stripQuotationMarkers(input)).toBe('text');
  });

  it('handles nested markers', () => {
    const input = '<q canonical-bypass>outer <q canonical-bypass>inner</q></q>';
    expect(stripQuotationMarkers(input)).toBe('outer inner');
  });
});

// ── Quotation + render fixture tests ────────────────────

describe('renderDisplay with quotation fixtures', () => {
  const quotationFixtures = loadFixturePairs(QUOTATION_FIXTURES);
  for (const fixture of quotationFixtures) {
    it(`fixture: ${fixture.name}`, () => {
      const result = renderDisplay(fixture.input, TEST_DISPLAY_MAP);
      expect(result.rendered).toBe(fixture.expected);
    });
  }
});

// The DictionaryLoader and lintDictionary tests read the real dictionary: dictionary.aipack.test.ts (t/2818).

// ── Fixture count verification ──────────────────────────

describe('fixture counts', () => {
  it('has at least 20 render fixtures', () => {
    const count = fs.readdirSync(RENDER_FIXTURES).filter((f) => f.endsWith('.input.md')).length;
    expect(count).toBeGreaterThanOrEqual(20);
  });

  it('has at least 16 quotation fixtures', () => {
    const count = fs.readdirSync(QUOTATION_FIXTURES).filter((f) => f.endsWith('.input.md')).length;
    expect(count).toBeGreaterThanOrEqual(16);
  });

  it('every input fixture has a matching expected fixture', () => {
    for (const dir of [RENDER_FIXTURES, QUOTATION_FIXTURES]) {
      const inputs = fs.readdirSync(dir).filter((f) => f.endsWith('.input.md'));
      for (const input of inputs) {
        const expected = input.replace('.input.md', '.expected.md');
        expect(fs.existsSync(path.join(dir, expected)), `Missing ${expected}`).toBe(true);
      }
    }
  });
});
