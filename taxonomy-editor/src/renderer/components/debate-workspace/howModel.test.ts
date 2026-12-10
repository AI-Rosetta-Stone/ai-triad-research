// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: the How (details) list: Theory first, then the registry's sections in registry order under a heading per group; Engine is desktop-only on the web.
import { describe, it, expect, vi } from 'vitest';
import type { DebateSession } from '@lib/debate/types';

vi.mock('@bridge', () => ({
  api: {
    loadTaxonomyFile: vi.fn().mockResolvedValue(null), loadPolicyRegistry: vi.fn().mockResolvedValue(null), loadEdges: vi.fn().mockResolvedValue(null),
    onReloadTaxonomy: vi.fn().mockReturnValue(() => {}), onDiagnosticsStateUpdate: vi.fn().mockReturnValue(() => {}), clipboardWriteText: vi.fn(),
  },
  isElectronMode: () => true,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { howEntries as entriesOf, resolveHow, THEORY_ID } from './howModel';
import { visibleDiagnosticsSections } from '../debate-diagnostics/diagnosticsRegistry';

const howEntries = (d: DebateSession, hosted: boolean) => entriesOf(visibleDiagnosticsSections(d, { hosted }));

const debate = {
  id: 'd', title: 'T', topic: { original: 'q', refined: null, final: 'q' }, transcript: [{ id: 'S1', type: 'statement', speaker: 'accelerationist', content: 'x', taxonomy_refs: [] }], context_summaries: [],
} as unknown as DebateSession;

const shape = (hosted: boolean) => howEntries(debate, hosted).map(e => (e.kind === 'heading' ? `# ${e.label}` : e.id));

describe('howEntries', () => {
  it('lists Theory and Mechanisms first, then the groups in order, each under its heading (desktop)', () => {
    const s = shape(false);
    expect(s[0]).toBe(THEORY_ID);
    expect(s.filter(x => x.startsWith('# '))).toEqual(['# Debate', '# Evidence', '# Engine']);
    expect(s.indexOf('# Debate')).toBeLessThan(s.indexOf('transcript'));
    expect(s.indexOf('transcript')).toBeLessThan(s.indexOf('# Evidence'));
    expect(s.indexOf('extraction')).toBeLessThan(s.indexOf('# Engine'));
    expect(s.indexOf('# Engine')).toBeLessThan(s.indexOf('exclusion-overview'));
  });
  it('on the web build leaves out the Engine group and its heading (D-111)', () => {
    const s = shape(true);
    expect(s).not.toContain('# Engine');
    expect(s).not.toContain('exclusion-overview');
    expect(s).not.toContain('prompt-diff');
    expect(s).toContain('# Evidence');
  });
  it('omits a section the debate has no data for', () => {
    expect(shape(false)).not.toContain('argument-network');
    expect(shape(false)).not.toContain('steelmans');
  });
  it('puts a section badge after its label (the Extraction plateau warning)', () => {
    const e = entriesOf([{ def: { id: 'extraction', group: 'evidence', label: 'Extraction' }, label: 'Extraction', badge: '⚠' }] as never);
    expect(e.find(x => x.kind === 'item' && x.id === 'extraction')).toMatchObject({ label: 'Extraction ⚠', crumb: 'Extraction' });
  });
  it('labels the items as the window does, with the crumb free of the count', () => {
    const t = howEntries(debate, false).find(e => e.kind === 'item' && e.id === 'transcript');
    expect(t && t.kind === 'item' && [t.label, t.crumb]).toEqual(['Transcript (1 stmts / 1 total)', 'Transcript']);
  });
});

describe('resolveHow', () => {
  const entries = howEntries(debate, true);
  it('keeps a listed item and shows the theory page for anything else (absent, unknown, hidden on the web)', () => {
    expect(resolveHow('transcript', entries)).toBe('transcript');
    expect(resolveHow(null, entries)).toBe(THEORY_ID);
    expect(resolveHow('nonsense', entries)).toBe(THEORY_ID);
    expect(resolveHow('prompt-diff', entries)).toBe(THEORY_ID);
    expect(resolveHow('# Debate', entries)).toBe(THEORY_ID);
  });
});
