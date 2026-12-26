// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: runs a fixture pack with its own camp keys

// @vitest-environment node
// t/3326, t/3327: the debate_tested backfill on another topic records its debates on its own camp files, marks an idea reworded since
// its debate as stale, changes nothing on a second run, and leaves out debates of another topic or without recorded wording.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBackfill } from './backfillDebateTested.js';
import { computeDescriptionHash } from './debateTestedHash.js';
import { selectTopic } from './topicSelect.js';
import type { PovNode } from './taxonomyTypes.js';
import type { TopicContext } from '../topic/context.js';

const PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const TESTED = 'bld-beliefs-002';
const REWORDED = 'bld-desires-001';
let root: string;
let topic: TopicContext;

const campFile = () => path.join(root, 'taxonomy', 'data', 'builder.json');
const nodes = (): PovNode[] => (JSON.parse(fs.readFileSync(campFile(), 'utf-8')) as { nodes: PovNode[] }).nodes;
const record = (id: string) => nodes().find(n => n.id === id)?.graph_attributes?.debate_tested;

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: root, stdio: 'pipe', windowsHide: true });
const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'fixture'); };

function save(id: string, over: Record<string, unknown> = {}): void {
  const wording = Object.fromEntries(nodes().map(n => [n.id, computeDescriptionHash(n.description)]));
  fs.writeFileSync(path.join(root, 'debates', `debate-${id}.json`), JSON.stringify({
    id, topic_id: 'tidal-power', created_at: '2026-09-05T10:00:00Z', idea_wording_hashes: wording,
    transcript: [{ speaker: 'builder', taxonomy_refs: [TESTED, REWORDED] }],
    ...over,
  }));
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-topic-'));
  fs.cpSync(PACK, root, { recursive: true });
  fs.rmSync(path.join(root, 'debates'), { recursive: true, force: true });
  fs.mkdirSync(path.join(root, 'debates'));
  git('init', '-q');
  commit();
  topic = (await selectTopic(root, root)).ctx;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

describe('runBackfill on a topic other than AI (t/3326)', () => {
  // A committed link leaves git's status clean. Windows needs a privilege to make a file link, so these run where one can be made.
  it.for([['outside the folder', false], ['inside the folder', true]] as const)('refuses --write when a camp file is a link to a file %s, writing none', async ([_where, inside], ctx) => {
    save('d1');
    const linked = path.join(root, 'taxonomy', 'data', path.basename(topic.camps.at(-1)!.taxonomyFile));
    const elsewhere = inside ? root : fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-outside-'));
    const target = path.join(elsewhere, 'target.json');
    fs.renameSync(linked, target);
    try { fs.symlinkSync(target, linked, 'file'); } catch { ctx.skip(); }
    commit();
    const before = [campFile(), target].map(f => fs.readFileSync(f, 'utf-8'));
    await expect(runBackfill(root, true, topic)).rejects.toThrow(/link/);
    expect([campFile(), target].map(f => fs.readFileSync(f, 'utf-8'))).toEqual(before);
    if (!inside) fs.rmSync(elsewhere, { recursive: true, force: true });
  });

  // A junction needs no privilege on Windows; elsewhere the type is ignored and this is a folder link.
  it.each([['outside the folder', false], ['inside the folder', true]])('refuses --write when the camp files\' folder is a link to one %s, writing none', async (_where, inside) => {
    save('d1');
    const data = path.join(root, 'taxonomy', 'data');
    const elsewhere = inside ? path.join(root, 'moved') : fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-outside-'));
    fs.cpSync(data, elsewhere, { recursive: true });
    fs.rmSync(data, { recursive: true });
    fs.symlinkSync(elsewhere, data, 'junction');
    const target = path.join(elsewhere, 'builder.json');
    const before = fs.readFileSync(target, 'utf-8');
    await expect(runBackfill(root, true, topic)).rejects.toThrow(/link/);
    expect(fs.readFileSync(target, 'utf-8')).toBe(before);
    if (!inside) fs.rmSync(elsewhere, { recursive: true, force: true });
  });

  it('reads no debate through a debates folder that is a link out of the folder', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-outside-'));
    save('d1');
    fs.cpSync(path.join(root, 'debates'), outside, { recursive: true });
    fs.rmSync(path.join(root, 'debates'), { recursive: true });
    fs.symlinkSync(outside, path.join(root, 'debates'), 'junction');
    await expect(runBackfill(root, false, topic)).rejects.toThrow(/resolves outside/);
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('skips a saved debate that is a link to a file outside the folder', async ctx => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-outside-'));
    save('d1');
    const saved = path.join(root, 'debates', 'debate-d1.json');
    const target = path.join(elsewhere, 'debate-d1.json');
    fs.renameSync(saved, target);
    try { fs.symlinkSync(target, saved, 'file'); } catch { ctx.skip(); }
    const stats = await runBackfill(root, false, topic);
    expect([stats.sessionsProcessed, stats.sessionsSkipped, stats.nodesUpdated.size]).toEqual([0, 1, 0]);
    fs.rmSync(elsewhere, { recursive: true, force: true });
  });

  it('refuses --write on a camp file with uncommitted edits', async () => {
    save('d1');
    fs.appendFileSync(campFile(), '\n');
    const before = fs.readFileSync(campFile(), 'utf-8');
    await expect(runBackfill(root, true, topic)).rejects.toThrow(/uncommitted edits/);
    expect(fs.readFileSync(campFile(), 'utf-8')).toBe(before);
  });

  it('refuses --write in a folder that is no git repository', async () => {
    save('d1');
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
    const before = fs.readFileSync(campFile(), 'utf-8');
    await expect(runBackfill(root, true, topic)).rejects.toThrow(/git_missing/);
    expect(fs.readFileSync(campFile(), 'utf-8')).toBe(before);
  });

  it('writes without running a program the folder\'s git settings name, which plain git would run', async () => {
    save('d1');
    const marker = path.join(root, 'ran.txt').split(path.sep).join('/');
    git('config', 'core.fsmonitor', `echo ran > "${marker}"; false`);
    await runBackfill(root, true, topic);
    expect(fs.existsSync(marker)).toBe(false);
    git('status');   // the control: without the pack policy's overrides the same setting does run
    expect(fs.existsSync(marker)).toBe(true);
  });

  it('records its debates on its own camp files, and a second run changes nothing', async () => {
    save('d1');
    const first = await runBackfill(root, true, topic);
    expect([...first.nodesUpdated].sort()).toEqual([TESTED, REWORDED].sort());
    expect(record(TESTED)?.record.map(e => e.debate_id)).toEqual(['d1']);
    const written = fs.readFileSync(campFile(), 'utf-8');
    commit();
    const second = await runBackfill(root, true, topic);
    expect(second.nodesUpdated.size).toBe(0);
    expect(fs.readFileSync(campFile(), 'utf-8')).toBe(written);
  }, 20_000);   // two full runs and a git commit: over 5 s when the whole suite runs beside it

  it('marks an idea reworded since its debate as stale, and the others not', async () => {
    save('d1');
    const data = JSON.parse(fs.readFileSync(campFile(), 'utf-8')) as { nodes: PovNode[] };
    data.nodes.find(n => n.id === REWORDED)!.description += ' Reworded after the debate.';
    fs.writeFileSync(campFile(), JSON.stringify(data));
    commit();
    await runBackfill(root, true, topic);
    const stale = (id: string) => record(id)!.description_hash !== computeDescriptionHash(nodes().find(n => n.id === id)!.description);
    expect(stale(REWORDED)).toBe(true);
    expect(stale(TESTED)).toBe(false);
  });

  it('takes the wording of the newest debate that recorded one', async () => {
    save('d1', { created_at: '2026-09-05T10:00:00Z', idea_wording_hashes: { [TESTED]: 'sha256:old' } });
    save('d2', { created_at: '2026-09-06T10:00:00Z', idea_wording_hashes: { [TESTED]: 'sha256:new' } });
    await runBackfill(root, true, topic);
    expect(record(TESTED)?.description_hash).toBe('sha256:new');
  });

  it('leaves out a debate of another topic, of no topic, or without recorded wording', async () => {
    save('other', { topic_id: 'orchard-trade' });
    save('untagged', { topic_id: undefined });
    save('unworded', { idea_wording_hashes: undefined });
    const stats = await runBackfill(root, true, topic);
    expect(stats.sessionsSkipped).toBe(3);
    expect(stats.nodesUpdated.size).toBe(0);
    expect(vi.mocked(console.log).mock.calls.join('\n')).toContain('does not record the wording');
  });

  it('writes nothing on a dry run', async () => {
    save('d1');
    const before = fs.readFileSync(campFile(), 'utf-8');
    await runBackfill(root, false, topic);
    expect(fs.readFileSync(campFile(), 'utf-8')).toBe(before);
  });
});
