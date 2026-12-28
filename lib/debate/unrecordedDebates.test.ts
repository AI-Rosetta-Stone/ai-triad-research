// t/3657: the listing of saved debates a backfill would still add entries for.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backfillPart, backfillPlaces, listUnrecorded, runBackfill } from './backfillDebateTested.js';
import { formatUnrecorded } from './unrecordedDebates.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

let root: string;
let saved: string | undefined;
const taxFile = () => path.join(root, 'taxonomy', 'Origin', 'accelerationist.json');
const idea = (id: string) => ({ id, category: 'Beliefs', label: 'l', description: 'd', graph_attributes: {} });
const save = (id: string, day: string, over: Record<string, unknown> = {}) => fs.writeFileSync(path.join(root, 'debates', `debate-${id}.json`), JSON.stringify({
  id, title: `Title ${id}`, created_at: `${day}T10:00:00Z`, phase: 'closed',
  transcript: [{ type: 'opening', taxonomy_refs: [{ node_id: 'acc-beliefs-001' }] }, { type: 'concluding', taxonomy_refs: [] }],
  ...over,
}));

beforeEach(() => {
  saved = process.env['AI_TRIAD_DATA_ROOT'];
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'unrecorded-'));
  process.env['AI_TRIAD_DATA_ROOT'] = root;   // a synthetic data root, not the real AI data
  fs.mkdirSync(path.join(root, 'taxonomy', 'Origin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'debates'));
  for (const pov of ['accelerationist', 'safetyist', 'skeptic']) {
    const nodes = pov === 'accelerationist' ? [idea('acc-beliefs-001'), idea('acc-beliefs-002')] : [];
    fs.writeFileSync(path.join(root, 'taxonomy', 'Origin', `${pov}.json`), JSON.stringify({ pov, nodes }, null, 2) + '\n');
  }
});
afterEach(() => {
  if (saved !== undefined) process.env['AI_TRIAD_DATA_ROOT'] = saved;
  else delete process.env['AI_TRIAD_DATA_ROOT'];
  fs.rmSync(root, { recursive: true, force: true });
});

describe('listUnrecorded', () => {
  it('names each debate with ideas lacking an entry, oldest first, says whether it finished, and writes nothing', () => {
    save('b', '2026-09-09', { phase: 'opening', transcript: [{ type: 'opening', taxonomy_refs: ['acc-beliefs-001'] }] });
    save('a', '2026-09-05', { argument_network: { nodes: [{ taxonomy_refs: [{ node_id: 'acc-beliefs-002' }] }] } });
    save('none', '2026-09-01', { transcript: [] });   // cites nothing: a backfill would add nothing
    save('other', '2026-09-01', { topic_id: 'orchard-trade' });
    fs.writeFileSync(path.join(root, 'debates', 'debate-broken.json'), '{');
    const before = fs.readFileSync(taxFile(), 'utf-8');

    const found = listUnrecorded(root, BUILTIN_AI_CONTEXT);

    expect(found.map(d => [d.id, d.date, d.finished, d.phase, d.missing, d.ideas, d.listed])).toEqual([
      ['a', '2026-09-05', true, 'closed', 2, 2, false],
      ['b', '2026-09-09', false, 'opening', 1, 1, false],
    ]);
    expect(formatUnrecorded(found)).toContain('NOT FINISHED (opening)  1 of 1 ideas  Title b');
    expect(fs.readFileSync(taxFile(), 'utf-8')).toBe(before);
  });

  it('lists nothing after a backfill, then a debate saved again with another idea as already in a record', async () => {
    save('a', '2026-09-05');
    await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    expect(listUnrecorded(root, BUILTIN_AI_CONTEXT)).toEqual([]);

    save('a', '2026-09-05', { transcript: [{ type: 'opening', taxonomy_refs: ['acc-beliefs-001', 'acc-beliefs-002'] }] });
    expect(listUnrecorded(root, BUILTIN_AI_CONTEXT).map(d => [d.missing, d.ideas, d.listed])).toEqual([[1, 2, true]]);
  });

  it('adds new debates and corrections separately, and new debates only unless asked', async () => {
    const cites = (...ids: string[]) => ({ transcript: [{ type: 'opening', taxonomy_refs: ids }] });
    save('old', '2026-09-05', cites('acc-beliefs-001'));
    await runBackfill(root, true, BUILTIN_AI_CONTEXT);
    save('old', '2026-09-05', cites('acc-beliefs-001', 'acc-beliefs-002'));   // now in a record, with an entry missing
    save('new', '2026-09-09', cites('acc-beliefs-001'));
    const before = fs.readFileSync(taxFile(), 'utf-8');
    const run = (part?: 'corrections' | 'both') => runBackfill(root, false, BUILTIN_AI_CONTEXT, false, undefined, part);
    const added = async (part?: 'corrections' | 'both') => (await run(part)).entriesCreated;

    expect(await added()).toBe(1);                 // the new debate only
    expect(await added('corrections')).toBe(1);    // the older debate's missing entry only
    expect(await added('both')).toBe(2);
    expect(fs.readFileSync(taxFile(), 'utf-8')).toBe(before);
  });

  it('reads --entries, defaulting to new debates, and refuses another value', () => {
    expect(backfillPart([])).toBe('new');
    expect(backfillPart(['--entries', 'corrections'])).toBe('corrections');
    expect(() => backfillPart(['--entries', '--write'])).toThrow(/--entries takes/);
  });

  it('refuses --write with --list-unrecorded', () => {
    expect(() => backfillPlaces(['--list-unrecorded', '--write', '--data-root', root])).toThrow(/only reads/);
  });
});
