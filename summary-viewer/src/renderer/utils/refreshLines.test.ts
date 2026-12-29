// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3704 / t/3683: the refresh-line rule Design asked for on #9140 - a Z.AI row and any keyless
// service must not go amber, and a row shows the plain reason of an ActionableError block.
import { describe, expect, it } from 'vitest';
import { listingFailed, plainReason } from './refreshLines';

describe('listingFailed (t/3683 rule)', () => {
  it('does not fail a Z.AI row: it has no model list to read', () => {
    expect(listingFailed('zai', { ok: false })).toBe(false);
    expect(listingFailed('zai', { ok: false, error: 'anything at all' })).toBe(false);
  });

  it('does not fail a row whose failure is a missing key: there is nothing to check', () => {
    expect(listingFailed('gemini', { ok: false, error: 'No API key configured' })).toBe(false);
    expect(listingFailed('moonshot', { ok: false, error: 'No API key configured' })).toBe(false);
  });

  it('fails a healthy row on nothing and a genuine failure on the rest', () => {
    expect(listingFailed('gemini', { ok: true })).toBe(false);
    expect(listingFailed('xai', { ok: false, error: 'Rate limited' })).toBe(true);
    expect(listingFailed('ollama', { ok: false, error: 'Connection refused' })).toBe(true);
  });
});

describe('plainReason', () => {
  it('shows only the Error line of an ActionableError block', () => {
    const block = 'Goal: refresh models\nProblem: upstream timeout\nError: Rate limited\nNext Steps: retry';
    expect(plainReason(block)).toBe('Rate limited');
  });

  it('passes a plain reason through untouched', () => {
    expect(plainReason('Connection refused')).toBe('Connection refused');
  });
});