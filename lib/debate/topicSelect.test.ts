import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectTopic, resolveSeats, loadSelectedTaxonomy } from './topicSelect.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PACK_A = path.resolve(here, '../topic/__fixtures__/two-pack/pack-a');
const PACK_B = path.resolve(here, '../topic/__fixtures__/two-pack/pack-b');
const REPO_ROOT = path.resolve(here, '../..');

describe('selectTopic (t/2813)', () => {
  it('no pack: the built-in AI topic, no domain phrase override, the three AI seats in order', async () => {
    const t = await selectTopic(undefined, REPO_ROOT);
    expect(t.ctx).toBe(BUILTIN_AI_CONTEXT);
    expect(t.domainPhrase).toBeUndefined();
    expect(t.defaultSeats).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(t.personas).toBeUndefined();   // t/2880: the built-in topic's souls are the code table's
  });

  it('a pack: its context, domain phrase and camps in declared order', async () => {
    const t = await selectTopic(PACK_A, REPO_ROOT);
    expect(t.ctx.id).toBe('tidal-power');
    expect(t.domainPhrase).toBe('tidal energy policy');
    expect(t.defaultSeats).toEqual(['builder', 'steward', 'witness']);
    expect(Object.keys(t.personas?.defaults ?? {}).sort()).toEqual(['builder', 'steward', 'witness']);   // t/2880: the pack's own personas
    expect(t.personas?.source).toBe('pack');
  });

  it('a relative pack path resolves against the base directory', async () => {
    const t = await selectTopic(path.relative(REPO_ROOT, PACK_A), REPO_ROOT);
    expect(t.ctx.id).toBe('tidal-power');
  });

  it('two packs do not share state: each gets its own context', async () => {
    const [a, b] = await Promise.all([selectTopic(PACK_A, REPO_ROOT), selectTopic(PACK_B, REPO_ROOT)]);
    expect(a.ctx.id).not.toBe(b.ctx.id);
    expect(a.defaultSeats).not.toEqual(b.defaultSeats);
  });

  it('a directory without topic.json is refused actionably, never the AI topic', async () => {
    const warn = vi.fn();
    await expect(selectTopic(path.join(REPO_ROOT, 'no-such-pack'), REPO_ROOT, warn)).rejects.toMatchObject({ code: 'topic_pack_not_found' });
  });

  it('a pack whose manifest is invalid is refused, not replaced by the AI topic', async () => {
    await expect(selectTopic(path.resolve(here, '../topic/__fixtures__/schemas-before-t1968'), REPO_ROOT)).rejects.toBeTruthy();
  });
});

describe('resolveSeats', () => {
  it('omitted: the topic camps in declared order', async () => {
    const t = await selectTopic(PACK_A, REPO_ROOT);
    expect(resolveSeats(undefined, t)).toEqual(['builder', 'steward', 'witness']);
  });
  it('explicit seats are kept as given (order and subset)', async () => {
    const t = await selectTopic(PACK_A, REPO_ROOT);
    expect(resolveSeats(['witness', 'builder'], t)).toEqual(['witness', 'builder']);
  });
  it('an AI camp is refused under a pack that has none', async () => {
    const t = await selectTopic(PACK_A, REPO_ROOT);
    expect(() => resolveSeats(['skeptic'], t)).toThrow(/Unknown debater: skeptic/);
  });
  it('an empty list is refused', async () => {
    const t = await selectTopic(undefined, REPO_ROOT);
    expect(() => resolveSeats([], t)).toThrow(/At least 1 debater/);
  });
  it('built-in: AI seats still validate', async () => {
    const t = await selectTopic(undefined, REPO_ROOT);
    expect(resolveSeats(['skeptic'], t)).toEqual(['skeptic']);
    expect(() => resolveSeats(['builder'], t)).toThrow(/Unknown debater/);
  });
});

describe('loadSelectedTaxonomy', () => {
  it('a pack loads its own camps, not the AI ones', async () => {
    const t = await selectTopic(PACK_A, REPO_ROOT);
    const tax = loadSelectedTaxonomy(t, REPO_ROOT);
    const keys = Object.keys(tax.camps ?? {});
    expect(keys.length ? keys : t.ctx.campKeys).toEqual(expect.arrayContaining(['builder']));
    expect(JSON.stringify(Object.keys(tax))).not.toMatch(/accelerationist/);
  });
});
