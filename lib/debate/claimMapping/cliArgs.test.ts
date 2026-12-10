// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { ActionableError } from '../errors.js';
import { parseArgs } from './cliArgs.js';

describe('parseArgs', () => {
  it('reads nodes, a real run\'s flags and the optional limits', () => {
    const a = parseArgs(['--node', 'saf-beliefs-296', '--node', 'acc-beliefs-001', '--out', 'C:/p/out', '--max-usd', '1', '--ledger-ref', 't/1050#170', '--first-node-max-usd', '0.05', '--confirm-spend']);
    expect(a).toEqual({ nodes: ['saf-beliefs-296', 'acc-beliefs-001'], out: 'C:/p/out', maxUsd: 1, ledgerRef: 't/1050#170', firstNodeMaxUsd: 0.05, confirmSpend: true });
  });
  it('is a dry run by default', () => {
    expect(parseArgs(['--select', '20']).confirmSpend).toBe(false);
    expect(parseArgs(['--select', '20']).select).toBe(20);
    expect(parseArgs(['--nodes-file', 'n.json']).nodesFile).toBe('n.json');
  });
  it.each([
    ['no node source', []],
    ['two node sources', ['--node', 'a', '--select', '5']],
    ['an unknown flag', ['--node', 'a', '--confirm']],
    ['a repeated flag', ['--select', '5', '--select', '6']],
    ['a flag without a value', ['--node']],
    ['a flag whose value is another flag', ['--node', '--out']],
    ['a bare word', ['--node', 'a', 'extra']],
    ['a zero cap', ['--node', 'a', '--max-usd', '0']],
    ['a cap that is not a number', ['--node', 'a', '--max-usd', 'lots']],
    ['a negative count', ['--select', '-3']],
    ['an infinite cap (it would switch the cap off)', ['--node', 'a', '--max-usd', 'Infinity']],
    ['an exponent that overflows to infinity', ['--node', 'a', '--max-usd', '1e999']],
    ['NaN as the cap', ['--node', 'a', '--max-usd', 'NaN']],
    ['an infinite first-node limit', ['--node', 'a', '--first-node-max-usd', 'Infinity']],
    ['NaN as the first-node limit', ['--node', 'a', '--first-node-max-usd', 'NaN']],
    ['an infinite node count', ['--select', 'Infinity']],
  ])('is refused: %s', (_name, argv) => {
    expect(() => parseArgs(argv)).toThrow(ActionableError);
  });
});
