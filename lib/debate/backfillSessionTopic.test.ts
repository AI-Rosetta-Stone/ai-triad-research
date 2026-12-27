// t/2937: the two debate backfills check each saved debate's own topic; one of another topic is skipped and writes nothing.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runBackfill } from './backfillDebateTested.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

let root: string;
let saved: string | undefined;
const taxFile = () => path.join(root, 'taxonomy', 'Origin', 'accelerationist.json');
const debate = (id: string, topic_id?: string) => JSON.stringify({
  id, ...(topic_id ? { topic_id } : {}), created_at: '2026-09-05T10:00:00Z', transcript: [{ speaker: 'accelerationist', taxonomy_refs: ['acc-beliefs-001'] }],
});

beforeEach(() => {
  saved = process.env['AI_TRIAD_DATA_ROOT'];
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-topic-'));
  process.env['AI_TRIAD_DATA_ROOT'] = root;   // a synthetic data root, not the real AI data
  fs.mkdirSync(path.join(root, 'taxonomy', 'Origin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'debates'));
  for (const pov of ['accelerationist', 'safetyist', 'skeptic']) {
    const nodes = pov === 'accelerationist' ? [{ id: 'acc-beliefs-001', category: 'Beliefs', label: 'l', description: 'd', graph_attributes: {} }] : [];
    fs.writeFileSync(path.join(root, 'taxonomy', 'Origin', `${pov}.json`), JSON.stringify({ pov, nodes }, null, 2) + '\n');   // the shape the backfill rewrites, so an untouched file stays byte for byte
  }
});
afterEach(() => {
  if (saved !== undefined) process.env['AI_TRIAD_DATA_ROOT'] = saved;
  else delete process.env['AI_TRIAD_DATA_ROOT'];
  fs.rmSync(root, { recursive: true, force: true });
});

describe('runBackfill and a saved debate of another topic', () => {
  it('skips it and leaves the taxonomy file byte for byte, even with AI-looking ids', async () => {
    fs.writeFileSync(path.join(root, 'debates', 'debate-other.json'), debate('other', 'orchard-trade'));
    const before = fs.readFileSync(taxFile(), 'utf-8');
    const stats = await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    expect(stats.sessionsSkipped).toBe(1);
    expect(stats.sessionsProcessed).toBe(0);
    expect(fs.readFileSync(taxFile(), 'utf-8')).toBe(before);
  });
  it('still processes a debate with no topic_id, as before', async () => {
    fs.writeFileSync(path.join(root, 'debates', 'debate-old.json'), debate('old'));
    expect((await runBackfill(root, true, BUILTIN_AI_CONTEXT)).sessionsSkipped).toBe(0);
    expect(fs.readFileSync(taxFile(), 'utf-8')).toContain('debate_tested');
    expect(fs.readFileSync(taxFile(), 'utf-8')).toContain('testing_figures');   // t/3551
  });
  it('t/3551: a figures-only run writes the figures and adds no debate to any record', async () => {
    fs.writeFileSync(path.join(root, 'debates', 'debate-old.json'), debate('old'));
    const stats = await runBackfill(root, true, BUILTIN_AI_CONTEXT, true);
    const written = JSON.parse(fs.readFileSync(taxFile(), 'utf-8')).nodes[0].graph_attributes;
    expect(stats.entriesCreated).toBe(0);
    expect(written.debate_tested).toBeUndefined();
    expect(written.testing_figures).toMatchObject({ entries_counted: 0, standing_points: 0 });
  });
});

describe('backfill-evidence-qbaf (source pin: its main() runs on import)', () => {
  it('checks each session\'s topic before touching it', async () => {
    const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'backfill-evidence-qbaf.ts'), 'utf8');
    expect(src).toMatch(/checkSessionTopic\(session, BUILTIN_AI_CONTEXT\.id, 'backfill-evidence-qbaf'\)\.ok\) \{[\s\S]*?return null;/);
    expect(src).toMatch(/const session = readAiSession\(filePath, file\);\s*if \(!session\) continue;/);
  });
});
