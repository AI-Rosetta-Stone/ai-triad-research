// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S1: characterisation of povKeyForPath, which was two untested private copies (routes/sync.ts, server.ts). These expectations were
// taken from the original code; the extraction must not change any of them.
import { describe, it, expect } from 'vitest';
import { povKeyForPath } from '../taxonomyPovKey.js';

describe('povKeyForPath (t/1969 S1)', () => {
  it.each(['accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations'])('maps %s.json to its key', (key) => {
    expect(povKeyForPath(`${key}.json`)).toBe(key);
  });
  it('maps a nested path by its last segment', () => {
    expect(povKeyForPath('taxonomy/Origin/skeptic.json')).toBe('skeptic');
    expect(povKeyForPath('a/b/c/situations.json')).toBe('situations');
  });
  it.each(['skeptic.txt', 'skeptic', 'skeptic.json.bak', 'taxonomy/Origin/skeptic.JSON', 'skeptic.JSON'])('is null for a non-JSON name: %s', (p) => {
    expect(povKeyForPath(p)).toBeNull();
  });
  it.each(['topic.json', 'centrist.json', 'edges.json', 'Skeptic.json', 'acc.json', 'taxonomy/Origin/policy_actions.json', '.json'])('is null for an unknown name: %s', (p) => {
    expect(povKeyForPath(p)).toBeNull();
  });
  it('is null for an empty path and for a trailing slash', () => {
    expect(povKeyForPath('')).toBeNull();
    expect(povKeyForPath('taxonomy/Origin/')).toBeNull();
  });
  it('uses only the last segment, so a POV name as a directory does not count', () => {
    expect(povKeyForPath('skeptic.json/other.json')).toBeNull();
  });
  it('does not split on a backslash (the paths are git paths with forward slashes)', () => {
    expect(povKeyForPath('taxonomy\\Origin\\skeptic.json')).toBeNull();
  });
});
