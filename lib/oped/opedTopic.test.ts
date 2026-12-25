// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// An op-ed run on another topic grounds on that topic's taxonomy and camps (t/3272), against an invented pack.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTopicContext, parseTopicManifest, BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { loadOpEdGrounding, otherTopic, refuseOtherTopicForNow } from './opedTopic.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../topic/__fixtures__/two-pack/pack-a');
const pack = createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(ROOT, 'topic.json'), 'utf8')), 'pack-a'), { packRoot: ROOT });

describe('op-ed grounding for another topic', () => {
  it('loads the pack\'s nodes by its camps, and none for an AI camp', () => {
    const source = loadOpEdGrounding(pack, () => { throw new Error('the AI load must not run for a pack'); });
    for (const camp of pack.campKeys) expect(source.campNodes(camp).length, camp).toBeGreaterThan(0);
    expect(source.campNodes('accelerationist')).toEqual([]);
    expect(Object.values(source.campPrefixes)).toEqual([...pack.campKeys]);
  });

  it('treats no topic and the AI topic alike', () => {
    expect(otherTopic(undefined)).toBeUndefined();
    expect(otherTopic(BUILTIN_AI_CONTEXT)).toBeUndefined();
    expect(otherTopic(pack)).toBe(pack);
  });

  it('refuses to generate on another topic until its voices are supported', () => {
    expect(() => refuseOtherTopicForNow(pack)).toThrow(/camps' voices are not supported/);
    expect(() => refuseOtherTopicForNow(BUILTIN_AI_CONTEXT)).not.toThrow();
  });
});
