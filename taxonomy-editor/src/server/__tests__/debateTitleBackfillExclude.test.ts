// @vitest-environment node
/** t/2150 (TL p/50#400): apply --exclude-key-sha256 drops entries from THIS plan; nothing is written for them. */
import { describe, it, expect } from 'vitest';
import { dryRun, apply, SpendMeter, sha256, type DraftResult } from '../storage/debateTitleBackfill.js';

const debate = (id: string): string => JSON.stringify({ id, title: 'Top', source_type: 'url', source_ref: 'https://example.org/a', source_content: 'Body text of the source.', topic: { original: 'o', refined: null, final: 'final text' }, transcript: [] }, null, 2) + '\n';
async function* files(items: Array<{ key: string; raw: string }>) { for (const i of items) yield i; }
const ok = (title: string): DraftResult => ({ title, provenance: 'ai-drafted', model: 'gemini-2.5-flash-lite' });

async function setup() {
  const raws: Record<string, string> = { ka: debate('a'), kb: debate('b'), kc: debate('c') };
  const plan = await dryRun({ files: files(Object.entries(raws).map(([key, raw]) => ({ key, raw }))), draft: async t => ok(`T ${t.debateId}`), meter: new SpendMeter(3, { inputPer1M: 0.1, outputPer1M: 0.4 }), ticket: 't/2150', store: 's', model: 'm' });
  const m = new Map(Object.entries(raws)); const writes: string[] = [];
  const write = async (key: string, expected: string, next: string) => { if (m.get(key) !== expected) return false; m.set(key, next); writes.push(key); return true; };
  const list = () => files([...m].map(([key, raw]) => ({ key, raw })));
  return { raws, plan, m, writes, write, list };
}

describe('apply --exclude-key-sha256', () => {
  it('writes nothing for an excluded entry, writes the rest, and reports the exclusion (not as missing)', async () => {
    const { raws, plan, m, writes, write, list } = await setup();
    const r = await apply({ plan, files: list(), write, exclude: [sha256('kb')] });
    expect(r).toMatchObject({ written: 2, conflicts: [], missing: [], excluded: [sha256('kb')] });
    expect(writes.sort()).toEqual(['ka', 'kc']);
    expect(m.get('kb')).toBe(raws.kb); // untouched, byte for byte
  });
  it('several exclusions work together, and no exclusion writes everything', async () => {
    const { plan, writes, write, list } = await setup();
    const r = await apply({ plan, files: list(), write, exclude: [sha256('ka'), sha256('kc')] });
    expect(r.written).toBe(1); expect(writes).toEqual(['kb']); expect(r.excluded).toHaveLength(2);
    const s2 = await setup();
    expect((await apply({ plan: s2.plan, files: s2.list(), write: s2.write })).excluded).toEqual([]);
  });
  it('refuses a hash that is not in this plan, or is not a full 64-char hash, before any write', async () => {
    const { plan, writes, write, list } = await setup();
    await expect(apply({ plan, files: list(), write, exclude: [sha256('nope')] })).rejects.toThrow(/not a full key hash/);
    await expect(apply({ plan, files: list(), write, exclude: [sha256('ka').slice(0, 12)] })).rejects.toThrow(/not a full key hash/);
    expect(writes).toEqual([]);
  });
  it('the plan still has to match its own hash: an exclusion does not bypass the check', async () => {
    const { plan, write, list } = await setup();
    const tampered = { ...plan, entries: plan.entries.map(e => ({ ...e, sha256After: sha256('other') })) };
    await expect(apply({ plan: tampered, files: list(), write, exclude: [sha256('kb')] })).rejects.toThrow(/hash/);
  });
});
