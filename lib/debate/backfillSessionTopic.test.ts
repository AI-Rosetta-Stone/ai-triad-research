// t/2937: the two debate backfills check each saved debate's own topic; one of another topic is skipped and writes nothing.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backfillPlaces, runBackfill } from './backfillDebateTested.js';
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
  it('skips it and adds nothing to any record, even with AI-looking ids', async () => {
    fs.writeFileSync(path.join(root, 'debates', 'debate-other.json'), debate('other', 'orchard-trade'));
    const stats = await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    expect(stats.sessionsSkipped).toBe(1);
    expect(stats.sessionsProcessed).toBe(0);
    expect(fs.readFileSync(taxFile(), 'utf-8')).not.toContain('debate_tested');   // only the figures are written (t/3559)
  });
  it('still processes a debate with no topic_id, as before', async () => {
    fs.writeFileSync(path.join(root, 'debates', 'debate-old.json'), debate('old'));
    expect((await runBackfill(root, true, BUILTIN_AI_CONTEXT)).sessionsSkipped).toBe(0);
    expect(fs.readFileSync(taxFile(), 'utf-8')).toContain('debate_tested');
    expect(fs.readFileSync(taxFile(), 'utf-8')).toContain('testing_figures');   // t/3551
  });
  it('t/3559: recalculates the tier of an idea it adds nothing to, and a second run changes nothing', async () => {
    const data = JSON.parse(fs.readFileSync(taxFile(), 'utf-8'));
    data.nodes[0].graph_attributes.debate_tested = {
      tier: 'well_tested', sort_key: 3.5, engagements: 1, challenges: 1, held: 1, weakened: 0, revisions: [], last_tested: '2026-09-05', description_hash: 'h',
      record: [{ debate_id: 'gone', date: '2026-09-05', pipeline_version: 'p', verdict: 'held', strongest_attack_encountered: { type: 'rebut', strength: 0.9 }, claim_outcomes: { thrived: 1, survived: 0, died: 0 }, concession: null }],
    };
    fs.writeFileSync(taxFile(), JSON.stringify(data, null, 2) + '\n');

    await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    const once = fs.readFileSync(taxFile(), 'utf-8');
    expect(JSON.parse(once).nodes[0].graph_attributes.debate_tested.tier).toBe('contested');
    await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    expect(fs.readFileSync(taxFile(), 'utf-8')).toBe(once);
  });
  it('t/3640: counts an idea the transcript cites with a reference object, as saved debates do', async () => {
    fs.writeFileSync(path.join(root, 'debates', 'debate-obj.json'), JSON.stringify({
      id: 'obj', created_at: '2026-09-05T10:00:00Z', transcript: [{ speaker: 'accelerationist', taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'cited' }] }],
    }));
    expect((await runBackfill(root, true, BUILTIN_AI_CONTEXT)).entriesCreated).toBe(1);
  });
  it('t/3641: last_tested is the newest entry, whatever order the debates are read in', async () => {
    const dated = (id: string, day: string) => JSON.stringify({ id, created_at: `${day}T10:00:00Z`, transcript: [{ speaker: 'accelerationist', taxonomy_refs: ['acc-beliefs-001'] }] });
    fs.writeFileSync(path.join(root, 'debates', 'debate-a.json'), dated('a', '2026-09-09'));
    fs.writeFileSync(path.join(root, 'debates', 'debate-b.json'), dated('b', '2026-09-01'));   // read second, and older
    await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    expect(JSON.parse(fs.readFileSync(taxFile(), 'utf-8')).nodes[0].graph_attributes.debate_tested.last_tested).toBe('2026-09-09');
  });
  it('t/3641: corrects a stored date that is older than an entry it already has', async () => {
    const data = JSON.parse(fs.readFileSync(taxFile(), 'utf-8'));
    const entry = (date: string) => ({ debate_id: date, date, pipeline_version: 'p', verdict: 'cited', strongest_attack_encountered: null, claim_outcomes: { thrived: 0, survived: 0, died: 0 }, concession: null });
    data.nodes[0].graph_attributes.debate_tested = {
      tier: 'cited', sort_key: 0, engagements: 2, challenges: 0, held: 0, weakened: 0, revisions: [], last_tested: '2026-09-01', description_hash: 'h',
      record: [entry('2026-09-09'), entry('2026-09-01')],
    };
    fs.writeFileSync(taxFile(), JSON.stringify(data, null, 2) + '\n');
    await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    expect(JSON.parse(fs.readFileSync(taxFile(), 'utf-8')).nodes[0].graph_attributes.debate_tested.last_tested).toBe('2026-09-09');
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

describe('a backfill run\'s two places (t/3559)', () => {
  it('reads the debates from the folder it is given, and writes the data root', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-debates-'));
    fs.writeFileSync(path.join(elsewhere, 'debate-old.json'), debate('old'));
    const stats = await runBackfill(root, true, BUILTIN_AI_CONTEXT, false, elsewhere);
    expect(stats.entriesCreated).toBe(1);
    expect(fs.readdirSync(elsewhere)).toEqual(['debate-old.json']);
    fs.rmSync(elsewhere, { recursive: true, force: true });
  });

  it('refuses a write that does not name both places, or reads inside what it writes', () => {
    const inside = path.join(root, 'debates');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-debates-'));
    expect(() => backfillPlaces(['--write'])).toThrow(/needs --data-root/);
    expect(() => backfillPlaces(['--write', '--data-root', root])).toThrow(/needs --debates-from/);
    expect(() => backfillPlaces(['--write', '--data-root', root, '--debates-from', inside])).toThrow(/inside the data root/);
    expect(() => backfillPlaces(['--data-root'])).toThrow(/has no folder/);
    expect(backfillPlaces(['--write', '--data-root', root, '--debates-from', outside])).toMatchObject({ debatesFrom: fs.realpathSync(outside) });
    expect(backfillPlaces(['--write', '--figures-only', '--data-root', root])).toMatchObject({ dataRoot: fs.realpathSync(root) });
    expect(backfillPlaces([])).toEqual({ dataRoot: undefined, debatesFrom: undefined });
    // t/3606: another topic's run has its own folder: it names neither, and naming one is refused.
    expect(backfillPlaces(['--write'], 'cars')).toEqual({});
    expect(() => backfillPlaces(['--write', '--data-root', root], 'cars')).toThrow(/do not apply/);
    expect(() => backfillPlaces(['--debates-from', outside], 'cars')).toThrow(/do not apply/);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});

describe('backfill-evidence-qbaf (source pin: its main() runs on import)', () => {
  it('checks each session\'s topic before touching it', async () => {
    const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'backfill-evidence-qbaf.ts'), 'utf8');
    expect(src).toMatch(/checkSessionTopic\(session, BUILTIN_AI_CONTEXT\.id, 'backfill-evidence-qbaf'\)\.ok\) \{[\s\S]*?return null;/);
    expect(src).toMatch(/const session = readAiSession\(filePath, file\);\s*if \(!session\) continue;/);
  });
});
