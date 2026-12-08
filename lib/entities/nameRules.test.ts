// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { aliasBlockReason, aliasBlockRule, checkName, checkNames, NAME_REASONS } from './nameRules.js';

describe('checkName (HLD t1616 §13.1, TL t/1620#6)', () => {
  it('refuses empty and whitespace-only names', () => {
    for (const s of ['', '   ', ' \t']) expect(checkName(s)).toMatchObject({ ok: false, rule: 'empty', reason: 'a name cannot be empty' });
  });

  it('refuses a lowercase common word as a stop word and an upper/capitalised one as a common word', () => {
    expect(checkName('the')).toMatchObject({ ok: false, rule: 'stop', reason: "is a common word that can't be used as a name" });
    expect(checkName('AIM')).toMatchObject({ ok: false, rule: 'common_word', reason: "is also a common word, so it can't be used as a name" });
    expect(checkName('ACT')).toMatchObject({ ok: false, rule: 'common_word' });
    expect(checkName('Nature')).toMatchObject({ ok: false, rule: 'common_word' }); // aliasPolicy's own commonWords count too
  });

  it("refuses the policy's stop list", () => {
    expect(checkName('Polis')).toMatchObject({ ok: false, rule: 'stop' });
  });

  it('refuses a single word that is not a proper name or acronym', () => {
    for (const s of ['cloud', 'zorp', 'Q', 'x']) expect(checkName(s)).toMatchObject({ ok: false, rule: 'single_word', reason: 'single words must be a proper name or acronym' });
  });

  it('accepts a single-token acronym or proper name as exact_case, and a multi-word name as insensitive', () => {
    expect(checkName('NIST')).toEqual({ ok: true, surface: 'NIST', mode: 'exact_case' });
    expect(checkName('Anthropic')).toMatchObject({ ok: true, mode: 'exact_case' });
    expect(checkName('national institute')).toEqual({ ok: true, surface: 'national institute', mode: 'insensitive' });
    expect(checkName('  Frontier Model Forum ')).toMatchObject({ ok: true, mode: 'insensitive' });
  });

  it('checkNames stops at the first refusal and reports each surface mode otherwise', () => {
    expect(checkNames(['NIST', 'two words'])).toEqual({ ok: true, modes: [{ surface: 'NIST', mode: 'exact_case' }, { surface: 'two words', mode: 'insensitive' }] });
    expect(checkNames(['NIST', 'AIM', 'the'])).toMatchObject({ ok: false, surface: 'AIM', rule: 'common_word' });
  });

  it('exposes the same wording to the editor: aliasBlockReason has no quoted name, aliasBlockRule is the code', () => {
    expect(aliasBlockReason('AIM')).toBe(NAME_REASONS.common_word);
    expect(aliasBlockReason('cloud')).toBe(NAME_REASONS.single_word);
    expect(aliasBlockReason('NIST')).toBeUndefined();
    expect(aliasBlockRule('')).toBe('empty');
    expect(aliasBlockRule('the')).toBe('stop');
    expect(aliasBlockRule('Frontier Forum')).toBeUndefined();
    for (const reason of Object.values(NAME_REASONS)) expect(reason).not.toMatch(/[“"]/);
  });
});
