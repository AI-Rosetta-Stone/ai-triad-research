// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2060 (t/2000): a missing taxonomy file is an ActionableError with httpStatus 404 and code TAXONOMY_FILE_NOT_FOUND
 * (the message is unchanged), from both readers. Real FilesystemBackend over an mkdtemp data root with no POV file.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

let dataRoot: string;

describe('a missing taxonomy file is a 404 with a stable code (t/2060)', () => {
  beforeAll(() => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2060-notfound-'));
    fs.mkdirSync(path.join(dataRoot, 'taxonomy', 'Origin'), { recursive: true });
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  });
  afterAll(() => { fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });

  const expected = (location: string) => ({
    name: 'ActionableError', httpStatus: 404, code: 'TAXONOMY_FILE_NOT_FOUND', goal: 'Read taxonomy file',
    problem: expect.stringMatching(/^Taxonomy file not found: .*accelerationist\.json$/), location,
    nextSteps: ['Verify the POV file exists in the active taxonomy directory'],
  });

  it('readTaxonomyFile', async () => {
    const fileIO = await import('../storage/fileIO.js');
    await expect(fileIO.readTaxonomyFile('accelerationist')).rejects.toMatchObject(expected('server/fileIO.ts → readTaxonomyFile'));
  });

  it('readTaxonomyFileRawWithVersion, and readTaxonomyFileWithVersion through it', async () => {
    const fileIO = await import('../storage/fileIO.js');
    await expect(fileIO.readTaxonomyFileRawWithVersion('accelerationist')).rejects.toMatchObject(expected('server/fileIO.ts -> readTaxonomyFileRawWithVersion'));
    await expect(fileIO.readTaxonomyFileWithVersion('accelerationist')).rejects.toMatchObject({ httpStatus: 404, code: 'TAXONOMY_FILE_NOT_FOUND' });
  });

  it('a present file still reads (no regression)', async () => {
    fs.writeFileSync(path.join(dataRoot, 'taxonomy', 'Origin', 'safetyist.json'), '{"nodes":[]}');
    const fileIO = await import('../storage/fileIO.js');
    await expect(fileIO.readTaxonomyFile('safetyist')).resolves.toEqual({ nodes: [] });
  });
});
