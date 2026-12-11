// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895: the cleanup tool is read-only by default and writes cleaned COPIES, never in place.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { carryChangesIntoContent, scanDebate, scanFolder, summaryOf, serialiseLike } from './synthesisReaderTextCli.js';

const LEAK = 'Should the trigger be compute or capability? C9 attacks C3. The disagreement list was empty, so this entry comes from the argument map.';
const synthesis = () => ({
  argument_map: [{ claim_id: 'C9', claimant: 'safetyist' }, { claim_id: 'C3', claimant: 'skeptic' }],
  areas_of_disagreement: [],
  preferences: [{ conflict: LEAK, rationale: 'C9 is stronger than C3.' }],
});
const debate = (id: string, over: Record<string, unknown> = {}) => ({ id, transcript: [{ type: 'concluding', content: `## Disputes\n\n- ${LEAK}\n\nPlain line.`, metadata: { synthesis: synthesis() } }], ...over });

describe('carryChangesIntoContent', () => {
  it('replaces a changed field text in the markdown and leaves everything else, including the claim ids of the argument map', () => {
    const md = `## Disputes

- ${LEAK}

## Argument map

- **C9** (Safetyist) [empirical]: a claim text
`;
    const c = carryChangesIntoContent(md, [{ before: LEAK, after: 'Should the trigger be compute or capability?' }]);
    expect(c).toMatchObject({ applied: 1, notFound: 0 });
    expect(c.text).toContain('- Should the trigger be compute or capability?\n');
    expect(c.text).toContain('- **C9** (Safetyist) [empirical]: a claim text');
    expect(c.text).not.toContain('disagreement list');
  });
  it('counts a changed field whose old text the markdown does not hold, and changes nothing for it', () => {
    expect(carryChangesIntoContent('Other text.', [{ before: 'gone', after: 'x' }])).toEqual({ text: 'Other text.', applied: 0, notFound: 1 });
  });
});

describe('scanDebate', () => {
  it('without clean it counts and changes nothing', () => {
    const d = debate('d1');
    const before = JSON.stringify(d);
    const s = scanDebate(d, false);
    expect(s.fieldsChanged).toBeGreaterThan(0);
    expect(s.contentReplacements).toBeGreaterThan(0);
    expect(s.emptyPhase1WithPreferences).toBe(true);
    expect(JSON.stringify(d)).toBe(before);
  });
  it('with clean it changes the synthesis fields and the content, and keeps claim_ids and the argument map', () => {
    const d: any = debate('d1');
    scanDebate(d, true);
    expect(JSON.stringify(d.transcript[0].metadata.synthesis.preferences)).not.toMatch(/\bC\d/);
    expect(d.transcript[0].content).not.toMatch(/disagreement list/);
    expect(d.transcript[0].content).toContain('Plain line.');
    expect(d.transcript[0].metadata.synthesis.argument_map[0].claim_id).toBe('C9');
  });
  it('reports degraded phases and does not regenerate anything', () => {
    const d: any = debate('d2');
    d.transcript[0].metadata.synthesis.degraded_phases = ['extract', 'map'];
    expect(scanDebate(d, false).degradedPhases).toEqual(['extract', 'map']);
  });
});

describe('scanFolder', () => {
  let dir: string;
  let out: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-')); out = path.join(dir, 'out'); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const write = (name: string, obj: unknown) => fs.writeFileSync(path.join(dir, name), typeof obj === 'string' ? obj : JSON.stringify(obj));

  it('dry run: counts and ids, writes nothing, skips glossary files and debates without a synthesis, reports unreadable files', () => {
    write('debate-a.json', debate('a'));
    write('debate-b.json', { id: 'b', transcript: [{ type: 'moderator', content: 'hi' }] });
    write('debate-a-glossary.json', debate('g'));
    write('debate-bad.json', '{not json');
    const before = fs.readdirSync(dir).sort();
    const r = scanFolder(dir);
    expect(r).toMatchObject({ scanned: 3, withSynthesis: 1 });
    expect(r.unreadable).toEqual(['debate-bad.json']);
    expect(summaryOf(r)).toMatchObject({ changedDebates: 1, emptyPhase1WithPreferences: 1 });
    expect((summaryOf(r).ids as any).changed).toEqual(['a']);
    expect(fs.readdirSync(dir).sort()).toEqual(before);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'debate-a.json'), 'utf8')).transcript[0].content).toContain('disagreement list');
  });

  it('--out writes a cleaned COPY of each changed debate and leaves the original untouched', () => {
    write('debate-a.json', debate('a'));
    write('debate-clean.json', { id: 'c', transcript: [{ type: 'concluding', content: 'Fine.', metadata: { synthesis: { preferences: [{ conflict: 'A clean question?' }] } } }] });
    const original = fs.readFileSync(path.join(dir, 'debate-a.json'), 'utf8');
    scanFolder(dir, out);
    expect(fs.readdirSync(out)).toEqual(['debate-a.json']);
    expect(fs.readFileSync(path.join(dir, 'debate-a.json'), 'utf8')).toBe(original);
    expect(fs.readFileSync(path.join(out, 'debate-a.json'), 'utf8')).not.toMatch(/disagreement list/);
  });
});

describe('scanFolder --out writes each copy the way the file was (t/1895: CRLF and the final newline are kept)', () => {
  let dir: string; let out: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtc-eol-')); out = fs.mkdtempSync(path.join(os.tmpdir(), 'rtc-eol-out-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); });
  const body = (id: string) => JSON.stringify(debate(id), null, 2);
  const run = (name: string, text: string) => { fs.writeFileSync(path.join(dir, name), text); scanFolder(dir, out); return fs.readFileSync(path.join(out, name), 'utf8'); };

  it('an LF file without a final newline stays that way', () => {
    const r = run('debate-lf.json', body('lf'));
    expect(r.includes('\r')).toBe(false);
    expect(r.endsWith('\n')).toBe(false);
  });
  it('a CRLF file stays CRLF everywhere, with no bare LF', () => {
    const r = run('debate-crlf.json', body('crlf').replace(/\n/g, '\r\n'));
    expect(r.includes('\r\n')).toBe(true);
    expect(r.replace(/\r\n/g, '').includes('\n')).toBe(false);
  });
  it('a final newline is kept (LF and CRLF)', () => {
    expect(run('debate-a.json', body('a') + '\n').endsWith('}\n')).toBe(true);
    expect(run('debate-b.json', body('b').replace(/\n/g, '\r\n') + '\r\n').endsWith('}\r\n')).toBe(true);
  });
  it('serialiseLike of an untouched parse equals the input byte for byte for all four layouts', () => {
    for (const raw of [body('x'), body('x') + '\n', body('x').replace(/\n/g, '\r\n'), body('x').replace(/\n/g, '\r\n') + '\r\n']) expect(serialiseLike(raw, JSON.parse(raw))).toBe(raw);
  });
});
