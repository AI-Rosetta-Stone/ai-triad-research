// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2159 (Phase 6 F1): the site's topic registry. The SITE_TOPICS setting wins; an absent one is derived from today's settings as one topic
// with one WARN; an invalid list fails the start; an id that is not in the list is a refusal that never echoes the id and never means the default.
import { describe, it, expect, vi } from 'vitest';
import path from 'path';
import { createTopicRegistry, UNKNOWN_TOPIC_CODE, SITE_TOPICS_REQUIRED_CODE, SITE_TOPICS_REQUIRED_INVALID_CODE } from '../topicRegistry.js';

const BUILTIN = 'ai-policy';
const TWO = JSON.stringify({
  default: 'ai-policy',
  topics: [
    { id: 'ai-policy', dataRoot: 'D:/data-a', stateRoot: 'D:/state-a', repo: 'org/ai-data', branch: 'main', installationId: '123', anonymousReading: true },
    { id: 'energy-policy', dataRoot: 'D:/topics/energy', stateRoot: 'D:/topics-state/energy' },
  ],
});
const notDerived = () => { throw new Error('derived() must not be read when the setting is present'); };
const make = (settingText: string | undefined, derived = notDerived as never, warn = vi.fn()) =>
  ({ warn, registry: createTopicRegistry({ settingText, derived, builtinTopicId: BUILTIN, warn }) });

describe('the derived key of an entry (t/2357, t/2358)', () => {
  it('a DERIVED one-topic list is required, by construction (it goes through the parser)', () => {
    const { registry } = make(undefined, (() => ({ dataRoot: 'D:/data-a', stateRoot: 'D:/data-a' })) as never);
    expect(registry.derived).toBe(true);
    expect(registry.forTopic(registry.defaultId).derived).toBe('required');
  });
  it('an explicit entry with no key is required; an entry that says optional is optional', () => {
    const { registry } = make(JSON.stringify({ default: 'alpha-pack', topics: [
      { id: 'alpha-pack', dataRoot: 'D:/a', stateRoot: 'D:/sa' },
      { id: 'beta-pack', dataRoot: 'D:/b', stateRoot: 'D:/sb', derived: 'optional' },
    ] }));
    expect(registry.forTopic('alpha-pack').derived).toBe('required');
    expect(registry.forTopic('beta-pack').derived).toBe('optional');
  });
});

describe('a SITE_TOPICS setting that is present', () => {
  it('is the list: ids, the default, and each topic\'s settings, with nothing derived and no WARN', () => {
    const { registry, warn } = make(TWO);
    expect(registry.derived).toBe(false);
    expect(registry.defaultId).toBe('ai-policy');
    expect(registry.ids()).toEqual(['ai-policy', 'energy-policy']);
    expect(registry.forTopic('ai-policy')).toMatchObject({ dataRoot: 'D:/data-a', stateRoot: 'D:/state-a', repo: 'org/ai-data', branch: 'main', installationId: '123', anonymousReading: true });
    expect(registry.forTopic('energy-policy').anonymousReading).toBe(false); // absent means off
    expect(warn).not.toHaveBeenCalled();
  });

  it('wins over today\'s settings: they are not even read', () => {
    expect(() => make(TWO)).not.toThrow();
  });

  it.each([
    ['not JSON', '{ nope', 'site_topics_not_json'],
    ['a list with no topics', JSON.stringify({ default: 'ai-policy', topics: [] }), 'site_topics_invalid'],
    ['a field the schema does not know (a secret must not ride along)', JSON.stringify({ default: 'ai-policy', topics: [{ id: 'ai-policy', dataRoot: 'D:/a', stateRoot: 'D:/a', privateKey: 'x' }] }), 'site_topics_invalid'],
    ['a duplicate id', JSON.stringify({ default: 'ai-policy', topics: [{ id: 'ai-policy', dataRoot: 'D:/a', stateRoot: 'D:/a' }, { id: 'ai-policy', dataRoot: 'D:/b', stateRoot: 'D:/b' }] }), 'site_topic_id_duplicate'],
    ['a default that names no topic', JSON.stringify({ default: 'other-topic', topics: [{ id: 'ai-policy', dataRoot: 'D:/a', stateRoot: 'D:/a' }] }), 'site_topic_default_missing'],
    ['roots of two topics that overlap', JSON.stringify({ default: 'ai-policy', topics: [{ id: 'ai-policy', dataRoot: 'D:/a', stateRoot: 'D:/a' }, { id: 'energy-policy', dataRoot: 'D:/a/topics/e', stateRoot: 'D:/s' }] }), 'site_topic_root_overlap'],
  ])('fails the start for %s, naming the setting', (_name, text, code) => {
    expect(() => make(text)).toThrow(expect.objectContaining({ code }));
    expect(() => make(text)).toThrow(/SITE_TOPICS/);
  });
});

describe('SITE_TOPICS_REQUIRED (TL p/16#1127): a site that serves two topics must not start without its list', () => {
  const required = (settingText: string | undefined, requiredText: string | undefined) =>
    createTopicRegistry({ settingText, requiredText, derived: () => ({ dataRoot: 'D:/data-a', stateRoot: 'D:/data-a' }), builtinTopicId: BUILTIN, warn: vi.fn() });

  it.each(['true', 'TRUE', ' 1 ', '1'])('required (%j) and SITE_TOPICS absent: the start fails with site_topics_required, naming both settings', (flag) => {
    for (const absent of [undefined, '', '  ']) {
      expect(() => required(absent, flag)).toThrow(expect.objectContaining({ code: SITE_TOPICS_REQUIRED_CODE }));
    }
    expect(() => required(undefined, flag)).toThrow(/SITE_TOPICS_REQUIRED is set but SITE_TOPICS is absent/);
  });

  it('required and SITE_TOPICS present: the list is used and nothing is derived', () => {
    const registry = required(TWO, 'true');
    expect(registry.derived).toBe(false);
    expect(registry.ids()).toEqual(['ai-policy', 'energy-policy']);
  });

  it.each([undefined, '', '  ', 'false', 'FALSE', '0'])('unset or false (%j): inert, an absent list derives one topic exactly as before', (flag) => {
    const registry = required(undefined, flag);
    expect(registry.derived).toBe(true);
    expect(registry.ids()).toEqual([BUILTIN]);
  });

  it.each(['yes', 'on', 'banana', '2'])('a value that is neither true nor false (%j) fails the start: a guard that silently reads as off guards nothing', (flag) => {
    expect(() => required(TWO, flag)).toThrow(expect.objectContaining({ code: SITE_TOPICS_REQUIRED_INVALID_CODE }));
    expect(() => required(undefined, flag)).toThrow(expect.objectContaining({ code: SITE_TOPICS_REQUIRED_INVALID_CODE }));
  });
});

describe('an absent setting (one topic, derived from today\'s settings)', () => {
  const settings = { dataRoot: 'D:/data-a', stateRoot: 'D:/state-a', repo: 'org/ai-data', branch: 'main', installationId: '42' };

  it('is one entry with the built-in id and today\'s settings, with exactly one WARN', () => {
    const { registry, warn } = make(undefined, () => settings);
    expect(registry.derived).toBe(true);
    expect(registry.defaultId).toBe(BUILTIN);
    expect(registry.ids()).toEqual([BUILTIN]);
    expect(registry.forTopic(BUILTIN)).toMatchObject({ id: BUILTIN, dataRoot: path.resolve('D:/data-a'), stateRoot: path.resolve('D:/state-a'), repo: 'org/ai-data', branch: 'main', installationId: '42', anonymousReading: false });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/SITE_TOPICS is not set/);
  });

  it('a blank setting counts as absent', () => {
    const { registry, warn } = make('   ', () => settings);
    expect(registry.derived).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('an optional field that does not fit the list\'s patterns is dropped with a second WARN, and the roots carry the entry', () => {
    const { registry, warn } = make(undefined, () => ({ ...settings, repo: 'not a repo', installationId: 'abc' }));
    const t = registry.forTopic(BUILTIN);
    expect(t.dataRoot).toBe(path.resolve('D:/data-a'));
    expect(t.repo).toBeUndefined();
    expect(t.installationId).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('the derived entry offers every tool: tools is all on the full branch, and on the roots-only branch when a stray repo value does not fit (t/2593)', () => {
    expect(make(undefined, () => settings).registry.forTopic(BUILTIN).tools).toBe('all');
    expect(make(undefined, () => ({ ...settings, repo: 'not a repo', installationId: 'abc' })).registry.forTopic(BUILTIN).tools).toBe('all');
  });

  it('an entry written in the list without tools is reading only, never all (the schema default)', () => {
    const { registry } = make(TWO);
    expect(registry.forTopic('energy-policy').tools).toEqual([]);
  });

  it('settings with no repo, branch or installation id are valid (a local run)', () => {
    const { registry } = make(undefined, () => ({ dataRoot: 'D:/data-a', stateRoot: 'D:/data-a' }));
    expect(registry.forTopic(BUILTIN).repo).toBeUndefined();
  });
});

describe('forTopic of an id that is not in the list', () => {
  const { registry } = make(TWO);

  it.each(['missing-topic', 'constructor', '__proto__', 'toString', '', 'AI-POLICY', 'ai-policy '])('refuses %j with unknown_topic and never returns the default', (id) => {
    expect(registry.has(id)).toBe(false);
    expect(() => registry.forTopic(id)).toThrow(expect.objectContaining({ code: UNKNOWN_TOPIC_CODE, httpStatus: 404 }));
  });

  it('the refusal carries a fixed message and never the raw id', () => {
    let caught: unknown;
    try { registry.forTopic('SECRET-RAW-ID-xyz'); } catch (e) { caught = e; }
    const text = `${(caught as Error).message} ${JSON.stringify(caught)} ${String(caught)}`;
    expect(text).toMatch(/Unknown topic/);
    expect(text).not.toContain('SECRET-RAW-ID-xyz');
  });
});
