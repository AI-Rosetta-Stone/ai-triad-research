// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2488: the node-title lookup of the desktop chat PDF. Pure; the camp files are faked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const records = vi.hoisted(() => [] as { level?: string; message?: string }[]);
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: { level?: string; message?: string }) => { records.push(e); } }) }));

import { createNodeTitleLookup } from '../chatNodeTitles.js';

beforeEach(() => { records.length = 0; });

describe('createNodeTitleLookup', () => {
  const files: Record<string, unknown> = {
    accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: '  Speed matters ' }, { id: 'acc-beliefs-002', label: '' }, { id: 7, label: 'bad id' }] },
    safetyist: { nodes: [{ id: 'saf-beliefs-001', label: 'Slow down' }] },
  };

  it('answers the trimmed label of a node, and undefined for an unknown id or a blank label', () => {
    const t = createNodeTitleLookup(['accelerationist', 'safetyist'], k => files[k]);
    expect(t('acc-beliefs-001')).toBe('Speed matters');
    expect(t('saf-beliefs-001')).toBe('Slow down');
    expect(t('acc-beliefs-002')).toBeUndefined();
    expect(t('nope')).toBeUndefined();
  });

  it('reads nothing until a title is asked for, and each camp file once', () => {
    const read = vi.fn((k: string) => files[k]);
    const t = createNodeTitleLookup(['accelerationist', 'safetyist'], read);
    expect(read).not.toHaveBeenCalled();
    t('acc-beliefs-001'); t('saf-beliefs-001'); t('x');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a camp file that fails to read or is malformed is skipped with a WARN; the others still answer', () => {
    const t = createNodeTitleLookup(['broken', 'odd', 'safetyist'], k => { if (k === 'broken') throw new Error('ENOENT'); return k === 'odd' ? { nodes: 'x' } : files[k]; });
    expect(t('saf-beliefs-001')).toBe('Slow down');
    expect(records.filter(r => r.level === 'warn')).toHaveLength(1);
    expect(records[0].message).toMatch(/broken taxonomy file/);
  });
});
