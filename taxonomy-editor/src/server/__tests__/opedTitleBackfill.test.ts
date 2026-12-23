// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2573: the Community op-ed short-title backfill: the pure core and the CLI's own parts. The write side is the chat core's (chatApply), exercised here on op-ed files. */

import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ContainerClient } from '@azure/storage-blob';
import { classifyOped, ledeOf, opedDryRun, OPED_SHORT_TITLE_MAX_CHARS } from '../storage/opedTitleBackfill.js';
import { opedBlobStore, makeOpedDraft, readableList, writePlanFiles, openStore } from '../storage/opedTitleBackfillCli.js';
import { runApply } from '../storage/chatTitleBackfillCli.js';
import { SpendMeter, sha256 } from '../storage/debateTitleBackfill.js';
import { excludeSetHash } from '../storage/debateTitleBackfillGuards.js';

const HEAD = 'Why every community deserves a say in how the local grid is planned and paid for';
const LEDE = 'Communities that host the wires and the plants carry the risk, and they should carry a vote on the plan too, not only a bill.';
const BODY = `## The 3 a.m. Question\n\n${LEDE}\n\nA second paragraph that follows the lede and is never fed to the drafter.`;
const oped = (id: string, o: Record<string, unknown> = {}, members?: unknown[]): string => JSON.stringify({
  id, topic: 'grid planning', created_at: '2026-01-01',
  opeds: members ?? [{ pov: 'acc', status: 'complete', headline: HEAD, body: BODY, stages: [] }, { pov: 'saf', status: 'complete', headline: 'Second voice headline that is also long enough to count', body: 'x' }],
  ...o,
}, null, 2) + '\n';
async function* files(m: Record<string, string>) { for (const [key, raw] of Object.entries(m)) yield { key, raw }; }
const meter = () => new SpendMeter(1, { inputPer1M: 1, outputPer1M: 1 });
const drafts = (title = 'Local grid planning needs a community vote') => async () => ({ title, provenance: 'ai-drafted' as const, model: 'gemini-2.5-flash-lite' });

let dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); dirs = []; });

describe('ledeOf', () => {
  it('skips a markdown heading and takes the first prose paragraph, preferring one of 40+ characters (Rosetta Stone 2, t/2573#5)', () => {
    expect(ledeOf(BODY)).toBe(LEDE);
    expect(ledeOf('# Title\n\nShort.\n\nA much longer paragraph that is certainly more than forty characters long.')).toBe('A much longer paragraph that is certainly more than forty characters long.');
    expect(ledeOf('# Only a heading')).toBe('');
    expect(ledeOf('x'.repeat(900)).length).toBe(600);
  });

  it('keeps the text under a heading that has no blank line after it (t/2573)', () => {
    const prose = 'It is three in the morning and the model is still answering questions.';
    expect(ledeOf(`## The 3 a.m. Question\n${prose}\n\nA later paragraph that is also long enough to be picked.`)).toBe(prose);
    expect(ledeOf(`## The 3 a.m. Question\r\n${prose}`)).toBe(prose);
    expect(ledeOf('#1 on the list is a hashtag line, not a heading, and stays.')).toBe('#1 on the list is a hashtag line, not a heading, and stays.');
  });
});

describe('classifyOped', () => {
  it('targets an op-ed whose first complete voice has a headline over the cap, with the headline and lede as fed to the drafter', () => {
    const c = classifyOped(oped('o1'));
    expect(c).toEqual({ kind: 'target', target: { opedId: 'o1', headline: HEAD, lede: LEDE, sourceText: `${HEAD}\n\n${LEDE}` } });
  });
  it('uses the FIRST COMPLETE voice (a running or headline-less voice before it is passed over)', () => {
    const c = classifyOped(oped('o1', {}, [{ status: 'running', headline: 'Not done yet, and a long headline too for this test' }, { status: 'complete', headline: ' ', body: 'x' }, { status: 'complete', headline: HEAD, body: BODY }]));
    expect(c.kind === 'target' && c.target.headline).toBe(HEAD);
  });
  it.each([
    ['has_short_title', oped('o', { short_title: 'Already there' })],
    ['human_edited', oped('o', { short_title: 'A person wrote this', title_provenance: 'human-edited' })],
    ['human_edited', oped('o', { title_provenance: 'human-edited' })],
    ['headline_within_cap', oped('o', {}, [{ status: 'complete', headline: 'x'.repeat(OPED_SHORT_TITLE_MAX_CHARS), body: 'b' }])],
    ['no_complete_member', oped('o', {}, [{ status: 'running', headline: HEAD }])],
    ['not_an_oped', JSON.stringify({ id: 'o', topic: 't' })],
    ['not_an_oped', '[1]'],
    ['unparseable', '{nope'],
  ])('skips as %s', (reason, raw) => { expect(classifyOped(raw)).toEqual({ kind: 'skip', reason }); });
});

describe('opedDryRun', () => {
  it('plans one drafted title per target, keeps the headline and lede for the list, and skips the rest by reason without a call', async () => {
    const draft = vi.fn(drafts());
    const { plan, sources } = await opedDryRun({
      files: files({ a: oped('a'), b: oped('b', { short_title: 's' }), c: oped('c', { title_provenance: 'human-edited' }), d: '{x', e: JSON.stringify({ id: 'e', topic: 't', opeds: [{ status: 'complete', headline: HEAD, body: BODY }] }) }),
      draft, meter: meter(), ticket: 't', store: 'prod', model: 'm',
    });
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ chatId: 'a', keySha256: sha256('a'), shortTitle: 'Local grid planning needs a community vote' });
    expect(plan.skipCounts).toEqual({ has_short_title: 1, human_edited: 1, unparseable: 1, not_roundtrip: 1 });
    expect(draft).toHaveBeenCalledTimes(1); // the compact (not round-trippable) file is not spent on
    expect(sources.get(sha256('a'))).toEqual({ headline: HEAD, lede: LEDE });
  });
  it('a fallback or failed draft is listed, never written', async () => {
    const fb = await opedDryRun({ files: files({ a: oped('a') }), draft: async () => ({ title: 'cut', provenance: 'fallback' }), meter: meter(), ticket: 't', store: 's', model: 'm' });
    expect(fb.plan.entries).toEqual([]); expect(fb.plan.listed).toMatchObject([{ reason: 'fallback_not_written' }]);
    const bad = await opedDryRun({ files: files({ a: oped('a') }), draft: async () => { throw new Error('x'); }, meter: meter(), ticket: 't', store: 's', model: 'm' });
    expect(bad.plan.listed).toMatchObject([{ reason: 'no_draft' }]);
  });
  it('a meter that stops DURING the draft call turns a fallback result into not-attempted, and an ai-drafted result is still planned (the check after the draft)', async () => {
    const stopsDuring = (provenance: 'ai-drafted' | 'fallback') => {
      const m = new SpendMeter(0.000001, { inputPer1M: 1000, outputPer1M: 1000 });
      return { m, draft: async () => { m.permit(1000, 1000); return { title: 'Local grid planning needs a community vote', provenance, model: 'm' }; } };
    };
    const fb = stopsDuring('fallback');
    const planFb = (await opedDryRun({ files: files({ a: oped('a') }), draft: fb.draft, meter: fb.m, ticket: 't', store: 's', model: 'm' })).plan;
    expect(planFb.entries).toEqual([]);
    expect(planFb.listed).toMatchObject([{ reason: 'not_attempted_spend_cap' }]); // not 'fallback_not_written': the cap is the reason
    const ok = stopsDuring('ai-drafted');
    const planOk = (await opedDryRun({ files: files({ a: oped('a') }), draft: ok.draft, meter: ok.m, ticket: 't', store: 's', model: 'm' })).plan;
    expect(planOk.entries).toHaveLength(1); // a title that WAS drafted is kept even though the meter stopped
    expect(planOk.capReached).toBe(true);
  });
  it('a stopped spend meter lists every target as not attempted and calls no draft', async () => {
    const m = new SpendMeter(0.000001, { inputPer1M: 1000, outputPer1M: 1000 });
    m.permit(1000, 1000);
    const draft = vi.fn(drafts());
    const { plan } = await opedDryRun({ files: files({ a: oped('a'), b: oped('b') }), draft, meter: m, ticket: 't', store: 's', model: 'm' });
    expect(draft).not.toHaveBeenCalled();
    expect(plan.listed.map((l) => l.reason)).toEqual(['not_attempted_spend_cap', 'not_attempted_spend_cap']);
  });
});

describe('the CLI parts', () => {
  it('makeOpedDraft drafts with kind oped and the headline plus lede as the text', async () => {
    const prompts: string[] = [];
    const draft = makeOpedDraft((async (p: string) => { prompts.push(p); return { text: '{"title":"Community vote on grid plans"}', model: 'gemini-2.5-flash-lite' }; }) as never);
    const out = await draft({ opedId: 'o1', headline: HEAD, lede: LEDE, sourceText: `${HEAD}\n\n${LEDE}` });
    expect(out).toEqual({ title: 'Community vote on grid plans', provenance: 'ai-drafted', model: 'gemini-2.5-flash-lite' });
    expect(prompts[0]).toContain(LEDE);
    expect(prompts[0]).not.toContain('second paragraph that follows');
  });
  it('the readable list and the plan files carry, per op-ed, the headline, the lede as fed and the drafted title; the frozen record holds hashes only', async () => {
    const { plan, sources } = await opedDryRun({ files: files({ a: oped('a') }), draft: drafts(), meter: meter(), ticket: 't/2573', store: 'prod', model: 'm' });
    const dir = fs.mkdtempSync(path.join(os.homedir(), '.t2573-files-')); dirs.push(dir);
    writePlanFiles(dir, 'prod', plan, sources);
    const list = fs.readFileSync(path.join(dir, 'list-opeds.md'), 'utf8');
    expect(list).toContain(HEAD); expect(list).toContain(LEDE); expect(list).toContain('Local grid planning needs a community vote'); expect(list).toContain(plan.planSha256);
    const frozen = fs.readFileSync(path.join(dir, 'frozen-opeds.json'), 'utf8');
    expect(frozen).not.toContain(HEAD.slice(0, 20));
    expect(JSON.parse(frozen)).toMatchObject({ sha256: plan.planSha256, plan_file_sha256: sha256(fs.readFileSync(path.join(dir, 'plan-opeds.json'), 'utf8')) });
    expect(readableList(plan, new Map())).toContain(plan.planSha256);
  });
  it('the store lists only community/opeds/oped-*.json and writes with If-Match; --store prod is required', async () => {
    const uploads: Array<{ name: string; ifMatch?: string }> = [];
    const blobs: Record<string, string> = { 'community/opeds/oped-a.json': oped('a'), 'community/opeds/index.json': '[]', 'community/opeds/oped-a.json.bak': '{}', 'community/chats/chat-a.json': '{}' };
    const container = {
      async *listBlobsFlat() { for (const name of Object.keys(blobs)) yield { name }; },
      getBlobClient: (name: string) => ({ download: async () => ({ etag: `e-${name}`, readableStreamBody: (async function* () { yield Buffer.from(blobs[name] as string); })() }) }),
      getBlockBlobClient: (name: string) => ({ upload: async (_b: Buffer, _n: number, o: { conditions: { ifMatch: string } }) => { uploads.push({ name, ifMatch: o.conditions.ifMatch }); } }),
    } as unknown as ContainerClient;
    const store = opedBlobStore(container);
    const keys: string[] = [];
    for await (const f of store.list()) keys.push(f.key);
    expect(keys).toEqual(['community/opeds/oped-a.json']);
    expect(await store.write('community/opeds/oped-a.json', '', 'n')).toBe(true);
    expect(uploads).toEqual([{ name: 'community/opeds/oped-a.json', ifMatch: 'e-community/opeds/oped-a.json' }]);
    expect(await store.write('community/opeds/oped-z.json', '', 'n')).toBe(false);
    expect(() => openStore(['dry-run'])).toThrow(/--store prod is required/);
  });
});

describe('apply through the chat tool, on op-ed files', () => {
  it('writes exactly the three title fields, leaves the voices and stages alone, and never writes a human-edited op-ed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const raws: Record<string, string> = { ka: oped('a'), kb: oped('b'), kc: oped('c', { title_provenance: 'human-edited' }) };
    const { plan } = await opedDryRun({ files: files(raws), draft: drafts(), meter: meter(), ticket: 't/2573', store: 'prod', model: 'm' });
    expect(plan.entries.map((e) => e.chatId).sort()).toEqual(['a', 'b']);
    const dir = fs.mkdtempSync(path.join(os.homedir(), '.t2573-apply-')); dirs.push(dir);
    const planText = JSON.stringify(plan, null, 2) + '\n';
    fs.writeFileSync(path.join(dir, 'plan.json'), planText, 'utf8');
    fs.writeFileSync(path.join(dir, 'frozen.json'), JSON.stringify({ sha256: plan.planSha256, plan_file_sha256: sha256(planText), area: 'opeds' }), 'utf8');
    const m = new Map(Object.entries(raws)); const writes: string[] = [];
    const store = { list: () => files(Object.fromEntries(m)), write: async (k: string, e: string, n: string) => { if (m.get(k) !== e) return false; m.set(k, n); writes.push(k); return true; } };
    await runApply(['apply', '--plan', path.join(dir, 'plan.json'), '--frozen', path.join(dir, 'frozen.json'), '--go', 't/2573#test', '--expect-sha256', plan.planSha256, '--backup-dir', path.join(dir, 'backups'), '--expect-exclude-sha256', excludeSetHash([])], store);
    expect(writes.sort()).toEqual(['ka', 'kb']);
    const after = JSON.parse(m.get('ka') as string) as Record<string, unknown>;
    const before = JSON.parse(raws.ka as string) as Record<string, unknown>;
    expect(after).toMatchObject({ short_title: 'Local grid planning needs a community vote', title_provenance: 'ai-drafted', title_model: 'gemini-2.5-flash-lite' });
    expect(after.opeds).toEqual(before.opeds);
    expect(m.get('kc')).toBe(raws.kc);
  });
});
