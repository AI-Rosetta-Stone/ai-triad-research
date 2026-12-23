// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { handleLine } from '../claims/jsonLinesBridge';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createEntityBridge, resolverVersion, runCli, SOURCE_FILES, type RegistryEntity } from './cli';

const REGISTRY: RegistryEntity[] = [
  { id: 'ent-openai', name: 'OpenAI', aliases: ['Open AI'], status: 'approved', entity_type: 'institution' },
  { id: 'ent-nature', name: 'Nature', aliases: [], status: 'approved', entity_type: 'artifact' },
  { id: 'ent-draft', name: 'Draftco', aliases: [], status: 'proposed', entity_type: 'institution' },
];

const bridge = (statuses?: string[]) => createEntityBridge(REGISTRY, { statuses, version: 'alias:test' });
const ask = async (b: ReturnType<typeof bridge>, req: unknown) => JSON.parse(await handleLine(JSON.stringify(req), b.handler));

describe('entities bridge', () => {
  it('echoes the id, carries both versions and the entity type on each hit', async () => {
    const b = bridge();
    const r = await ask(b, { id: 'doc-1', text: 'OpenAI released a model.' });
    expect(r).toMatchObject({ id: 'doc-1', resolver_version: 'alias:test', nfc_changed: false });
    expect(r.config_hash).toMatch(/^[0-9a-f]{12}$/);
    expect(r.hits).toEqual([{ start: 0, end: 6, quote: 'OpenAI', surface: 'OpenAI', entity_id: 'ent-openai', entity_type: 'institution', match_mode: 'insensitive' }]);
  });

  it('counts a non-BMP character as two UTF-16 units, so Substring offsets round-trip', async () => {
    const text = 'Launch 🚀🚀 by OpenAI today, then Open AI again.';
    const r = await ask(bridge(), { id: 'emoji', text });
    expect(r.hits).toHaveLength(2);
    for (const h of r.hits) expect(text.substring(h.start, h.end)).toBe(h.quote);
    // the 🚀 pair is 4 code units; the code-point index would be 2 smaller
    expect(r.hits[0].start).toBe(text.indexOf('OpenAI'));
    expect(r.hits[0].start).toBe([...text.slice(0, text.indexOf('OpenAI'))].length + 2);
  });

  it('matches a common word exact-case only (the shipped alias policy)', async () => {
    const r = await ask(bridge(), { id: 'd', text: 'In nature; a study published in Nature.' });
    expect(r.hits.map((h: { quote: string; match_mode: string }) => [h.quote, h.match_mode])).toEqual([['Nature', 'exact_case']]);
  });

  it('only scans approved entities by default and takes --statuses', async () => {
    expect((await ask(bridge(), { id: 'a', text: 'Draftco' })).hits).toEqual([]);
    const withDraft = bridge(['approved', 'proposed']);
    expect((await ask(withDraft, { id: 'b', text: 'Draftco' })).hits).toHaveLength(1);
    expect(withDraft.configHash).not.toBe(bridge().configHash);
  });

  it('flags text that was not NFC and reports offsets into the NFC form', async () => {
    const decomposed = 'Café OpenAI';
    const r = await ask(bridge(), { id: 'n', text: decomposed });
    expect(r.nfc_changed).toBe(true);
    expect(decomposed.normalize('NFC').substring(r.hits[0].start, r.hits[0].end)).toBe('OpenAI');
  });

  it('answers op info without scanning', async () => {
    expect(await ask(bridge(), { id: 'i', op: 'info' })).toMatchObject({ id: 'i', resolver_version: 'alias:test', entities: 3 });
  });

  it('turns a bad line into a per-line error that keeps the id when it has one', async () => {
    const b = bridge();
    expect(JSON.parse(await handleLine('not json', b.handler))).toMatchObject({ id: null, error: { code: 'invalid_json' } });
    expect(JSON.parse(await handleLine('{"text":"x"}', b.handler))).toMatchObject({ id: null, error: { code: 'invalid_request' } });
    expect(await ask(b, { id: 'x' })).toMatchObject({ id: 'x', error: { code: 'invalid_request' } });
    expect(await ask(b, { id: 'y', op: 'bogus' })).toMatchObject({ id: 'y', error: { code: 'unknown_op' } });
  });

  it('resolverVersion is stable and shaped', () => {
    expect(resolverVersion()).toMatch(/^alias:[0-9a-f]{12}$/);
    expect(resolverVersion()).toBe(resolverVersion());
  });
});

describe('entities resolver_version and config_hash (what a consumer keys reruns on)', () => {
  const makeDir = (contents: string[], eol = '\n'): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ent-ver-'));
    SOURCE_FILES.forEach((f, i) => fs.writeFileSync(path.join(dir, f), contents[i].replace(/\n/g, eol)));
    return dir;
  };
  const four = ['a1\nb1\n', 'c2\nd2\n', 'e3\n', 'f4\n'];

  it('is the same for LF and CRLF copies of the sources', () => {
    const lf = makeDir(four);
    const crlf = makeDir(four, '\r\n');
    expect(resolverVersion(crlf)).toBe(resolverVersion(lf));
    fs.rmSync(lf, { recursive: true, force: true });
    fs.rmSync(crlf, { recursive: true, force: true });
  });

  it('changes when the same contents move between files (the file names are mixed in) or a file changes', () => {
    const base = makeDir(four);
    const swapped = makeDir([four[1], four[0], four[2], four[3]]);
    const edited = makeDir([four[0], four[1], 'e3 changed\n', four[3]]);
    expect(resolverVersion(swapped)).not.toBe(resolverVersion(base));
    expect(resolverVersion(edited)).not.toBe(resolverVersion(base));
    for (const d of [base, swapped, edited]) fs.rmSync(d, { recursive: true, force: true });
  });

  it('config_hash covers the statuses even when the in-scope surfaces are identical', () => {
    const allApproved: RegistryEntity[] = [{ id: 'ent-a', name: 'Alpha Corp', aliases: [], status: 'approved', entity_type: 'institution' }];
    const one = createEntityBridge(allApproved, { statuses: ['approved'], version: 'v' });
    const two = createEntityBridge(allApproved, { statuses: ['approved', 'proposed'], version: 'v' });
    expect(two.matchers).toBe(one.matchers);
    expect(two.configHash).not.toBe(one.configHash);
  });
});

describe('entities cli process loop', () => {
  it('serves lines in order and exits 0 when stdin closes; refuses a missing registry with 2', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ent-cli-'));
    const file = path.join(dir, 'entities.json');
    fs.writeFileSync(file, JSON.stringify({ entities: REGISTRY }));
    const out: string[] = [];
    const input = Readable.from([`${JSON.stringify({ id: 'a', text: 'OpenAI' })}\n\n${JSON.stringify({ id: 'b', text: 'none' })}\n`]);
    expect(await runCli(['--entities', file], { input, write: (l) => out.push(l) })).toBe(0);
    expect(out.map((l) => JSON.parse(l).id)).toEqual(['a', 'b']);
    expect(await runCli(['--entities', path.join(dir, 'missing.json')], { input: Readable.from([]), write: () => {} })).toBe(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
