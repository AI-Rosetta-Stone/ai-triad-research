// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2875 step 1: the default topic's directory comes from its manifest. PARITY PIN: for the AI manifest the new resolution is byte-equal to the legacy one, so nothing changes
 * for the AI topic; a manifest with another `taxonomyDir` (a partner pack as a site's default topic) decides the directory instead of the legacy data config.
 */

import { describe, it, expect, afterEach, beforeEach, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getTaxonomyDir } from '../storage/fileIO.js';
import { createTopicContext } from '../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../lib/topic/builtinAi.js';
import type { TopicManifest } from '../../../lib/topic/schema.js';
import { getDataRoot } from '../config.js';
import {
  defaultTopicLayout, requireDefaultTopicLayout, setDefaultTopicLayout, resetDefaultTopicLayoutForTests, DEFAULT_TOPIC_LAYOUT_UNSET,
} from '../storage/defaultTopicLayout.js';

const M = BUILTIN_AI_MANIFEST as TopicManifest;
const ctxFor = (taxonomyDir: string, root = getDataRoot()) => createTopicContext({ ...M, topic: { ...M.topic, taxonomyDir } }, { packRoot: root });

describe('the default topic layout slot (t/2875)', () => {
  let root: string;
  beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'dtl-')); });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });
  beforeEach(() => { process.env.AI_TRIAD_DATA_ROOT = root; resetDefaultTopicLayoutForTests(); });
  afterEach(() => resetDefaultTopicLayoutForTests());

  it('PARITY: with the AI manifest the directory is byte-equal to the legacy resolution', () => {
    const legacy = getTaxonomyDir();
    setDefaultTopicLayout(createTopicContext(M, { packRoot: getDataRoot() }));
    expect(getTaxonomyDir()).toBe(legacy);
  });

  it('a manifest with another taxonomy directory decides the directory (a partner pack as the default topic), under the live data root', () => {
    const legacy = getTaxonomyDir();
    setDefaultTopicLayout(ctxFor('taxonomy/data'));
    const got = getTaxonomyDir();
    expect(got).not.toBe(legacy);
    expect(got).toBe(path.join(getDataRoot(), 'taxonomy', 'data'));
  });

  it('the root is the LIVE data root: a context resolved for an older root never decides where to read', () => {
    setDefaultTopicLayout(ctxFor('taxonomy/data', path.join(os.tmpdir(), 'old-root')));
    process.env.AI_TRIAD_DATA_ROOT = path.join(os.tmpdir(), 'new-root');
    expect(getTaxonomyDir()).toBe(path.join(path.resolve(os.tmpdir(), 'new-root'), 'taxonomy', 'data'));
  });

  it('the latest context wins (the resolver hands over its result on every call)', () => {
    setDefaultTopicLayout(ctxFor('taxonomy/one'));
    setDefaultTopicLayout(ctxFor('taxonomy/two'));
    expect(getTaxonomyDir()).toBe(path.join(getDataRoot(), 'taxonomy', 'two'));
  });

  it('never required (desktop, tests): null, and the legacy resolution applies', () => {
    expect(defaultTopicLayout()).toBeNull();
    expect(() => getTaxonomyDir()).not.toThrow();
  });

  it('required and no context yet: the read is REFUSED (503), never answered from the legacy config; the first context lifts it', () => {
    requireDefaultTopicLayout();
    expect(() => getTaxonomyDir()).toThrow(expect.objectContaining({ code: DEFAULT_TOPIC_LAYOUT_UNSET, httpStatus: 503 }));
    setDefaultTopicLayout(ctxFor('taxonomy/Origin'));
    expect(() => getTaxonomyDir()).not.toThrow();
  });
});
