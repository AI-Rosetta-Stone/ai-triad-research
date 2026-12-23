// t/2924 item 1 (CL 2 t/2924#14): each style rule is stated once; a soul line is dropped only where VOICE AUTHENTICITY carries the rule.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCharacterBlock, getReadingLevel, getStyleReinforcement } from './prompts/shared-helpers.js';
import { MUST_CORE_BEHAVIORS, STATEMENT_PARAGRAPHS } from './prompts/shared-instructions.js';
import type { PovInfo } from './types.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'soul-docs');
const souls = readdirSync(dir).filter(f => f.endsWith('.soul.json')).map(f => [f, JSON.parse(readFileSync(path.join(dir, f), 'utf-8'))] as const);
const BAN = 'Never open or close a paragraph with';

describe('soul voice hygiene beside VOICE AUTHENTICITY', () => {
  it.each(souls)('%s: the trimmed text only removes wording, and only where the shared block is', (_file, soul) => {
    const { voice_hygiene: full, voice_hygiene_with_shared_rules: trimmed } = soul.voice;
    expect(full).toContain(BAN);
    expect(trimmed).not.toContain(BAN);
    expect(trimmed).not.toMatch(/correctly (notes|identifies)|well-founded/);
    expect(trimmed.length).toBeLessThan(full.length);
    const info = soul as PovInfo;
    expect(getCharacterBlock('x', info, false, true)).not.toContain(BAN);
    expect(getCharacterBlock('x', info)).toContain(BAN);
  });
  it('the shared block still states what the soul lines said', () => {
    for (const rule of ['"Furthermore," "Moreover,"', 'It is important to note', 'Do not repeat statistics', '"correctly identifies,"']) {
      expect(MUST_CORE_BEHAVIORS).toContain(rule);
    }
  });
});

describe('policymaker reading rules are stated once', () => {
  it('the reminder keeps only the two sentence rules', () => {
    expect(getStyleReinforcement('policymakers')).toBe('STYLE REMINDER (re-read before writing): One idea per sentence. Maximum 30 words per sentence.');
    expect(getStyleReinforcement('general_public')).toContain('No jargon without');
  });
  it('the reader, one-idea and plain-words rules come from the grade line only', () => {
    const text = getReadingLevel('policymakers');
    expect(text.match(/congressional staffer/g)).toHaveLength(1);
    expect(text.match(/one idea per sentence/gi)).toHaveLength(1);
    expect(text.match(/plain words/g)).toHaveLength(1);
  });
  it('the paragraph rule shows the two characters, not a blank line', () => {
    expect(STATEMENT_PARAGRAPHS).toContain('(inside the JSON string, \\n\\n)');
  });
});
