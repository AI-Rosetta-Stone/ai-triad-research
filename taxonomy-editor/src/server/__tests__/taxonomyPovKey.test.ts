// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S1: characterisation of povKeyForPath, which was two untested private copies (routes/sync.ts, server.ts). Every S1 expectation below is
// unchanged by S2, which only adds the topic context as a required argument (here the built-in AI pack, whose taxonomy files are the five names the
// fixed set held). The S2 block pins that the names now come from the CONTEXT.
import { describe, it, expect } from 'vitest';
import { povKeyForPath } from '../taxonomyPovKey.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { createTopicContext } from '../../../../lib/topic/context.js';

const AI = BUILTIN_AI_CONTEXT;

describe('povKeyForPath (t/1969 S1, built-in AI pack)', () => {
  it.each(['accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations'])('maps %s.json to its key', (key) => {
    expect(povKeyForPath(`${key}.json`, AI)).toBe(key);
  });
  it('maps a nested path by its last segment', () => {
    expect(povKeyForPath('taxonomy/Origin/skeptic.json', AI)).toBe('skeptic');
    expect(povKeyForPath('a/b/c/situations.json', AI)).toBe('situations');
  });
  it.each(['skeptic.txt', 'skeptic', 'skeptic.json.bak', 'taxonomy/Origin/skeptic.JSON', 'skeptic.JSON'])('is null for a non-JSON name: %s', (p) => {
    expect(povKeyForPath(p, AI)).toBeNull();
  });
  it.each(['topic.json', 'centrist.json', 'edges.json', 'Skeptic.json', 'acc.json', 'taxonomy/Origin/policy_actions.json', '.json'])('is null for an unknown name: %s', (p) => {
    expect(povKeyForPath(p, AI)).toBeNull();
  });
  it('is null for an empty path and for a trailing slash', () => {
    expect(povKeyForPath('', AI)).toBeNull();
    expect(povKeyForPath('taxonomy/Origin/', AI)).toBeNull();
  });
  it('uses only the last segment, so a POV name as a directory does not count', () => {
    expect(povKeyForPath('skeptic.json/other.json', AI)).toBeNull();
  });
  it('does not split on a backslash (the paths are git paths with forward slashes)', () => {
    expect(povKeyForPath('taxonomy\\Origin\\skeptic.json', AI)).toBeNull();
  });
});

describe('povKeyForPath takes its names from the topic context (t/1969 S2)', () => {
  /** The AI pack with one camp renamed and the situations fallback removed: a different topic. */
  function otherTopic() {
    const m = structuredClone(BUILTIN_AI_MANIFEST) as { camps: { key: string; taxonomyFile: string }[]; situations: { file: string; fallbackFile?: string } };
    m.camps[0].key = 'centrist';
    m.camps[0].taxonomyFile = 'centrist.json';
    m.situations.file = 'scenes.json';
    delete m.situations.fallbackFile;
    return createTopicContext(m as never, { packRoot: 'D:/other' });
  }

  it('the built-in context names exactly the five files the fixed set held (nothing added, nothing dropped)', () => {
    const keys = ['accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations', 'centrist', 'scenes', 'topic', 'edges'].filter((k) => povKeyForPath(`${k}.json`, AI) !== null);
    expect(keys).toEqual(['accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations']);
  });
  it('another topic\'s files are recognised and the built-in names it does not declare are not', () => {
    const t = otherTopic();
    expect(povKeyForPath('x/centrist.json', t)).toBe('centrist');
    expect(povKeyForPath('x/scenes.json', t)).toBe('scenes');
    expect(povKeyForPath('x/skeptic.json', t)).toBe('skeptic');
    expect(povKeyForPath('x/accelerationist.json', t)).toBeNull(); // the renamed camp
    expect(povKeyForPath('x/situations.json', t)).toBeNull();      // renamed situations file
    expect(povKeyForPath('x/cross-cutting.json', t)).toBeNull();   // no fallback file declared
  });
});
