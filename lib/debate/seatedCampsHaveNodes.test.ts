// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: BUILTIN_AI_CONTEXT is used to check the message an AI-topic run gets

// @vitest-environment node
// t/3165: the command line and the MCP server refuse a debate whose seated camp has no taxonomy nodes, before any AI call.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { assertSeatedCampsHaveNodes } from './runDataRoot.js';
import { loadTaxonomyFor, loadTaxonomyIn } from './taxonomyLoader.js';
import { selectTopic } from './topicSelect.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const PACK = path.join(HERE, '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const SEATS = ['accelerationist', 'safetyist', 'skeptic'];

describe('assertSeatedCampsHaveNodes (t/3165)', () => {
  let empty: string;
  beforeAll(() => { empty = fs.mkdtempSync(path.join(os.tmpdir(), 't3165-')); vi.stubEnv('AI_TRIAD_DATA_ROOT', empty); });
  afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(empty, { recursive: true, force: true }); });

  it('refuses a data folder with no taxonomy, naming the folder and the variable', () => {
    const taxonomy = loadTaxonomyIn(BUILTIN_AI_CONTEXT, REPO);
    const refuse = () => assertSeatedCampsHaveNodes(taxonomy, SEATS, BUILTIN_AI_CONTEXT, () => REPO);
    expect(refuse).toThrow(path.resolve(empty));
    expect(refuse).toThrow('AI_TRIAD_DATA_ROOT');
  });

  it('refuses when one seated camp is empty, and allows a run that does not seat it', async () => {
    const topic = await selectTopic(PACK, PACK);
    const taxonomy = loadTaxonomyFor(topic.ctx);
    taxonomy.camps.steward = { ...taxonomy.camps.steward, nodes: [] };
    expect(() => assertSeatedCampsHaveNodes(taxonomy, topic.defaultSeats, topic.ctx, () => REPO)).toThrow('seated camp(s) steward');
    expect(() => assertSeatedCampsHaveNodes(taxonomy, ['builder', 'witness', 'user'], topic.ctx, () => REPO)).not.toThrow();
  });

  it('allows the two-pack fixture as it is', async () => {
    const topic = await selectTopic(PACK, PACK);
    expect(() => assertSeatedCampsHaveNodes(loadTaxonomyFor(topic.ctx), topic.defaultSeats, topic.ctx, () => REPO)).not.toThrow();
  });
});
