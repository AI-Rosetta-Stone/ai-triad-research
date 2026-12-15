// @vitest-environment node
/** t/2207 (Quality p/17#275): the 0700 half of the out-dir guard is pinned. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writePlanFiles } from '../storage/debateTitleBackfillCli.js';
import { PRIVATE_DIR_MODE } from '../storage/debateTitleBackfillGuards.js';
import type { Plan } from '../storage/debateTitleBackfill.js';

const plan = { ticket: 't/2150', store: 'prod', model: 'm', capUsd: 3, spentUsd: 0, calls: 0, capReached: false, entries: [], titleIndex: {}, listed: [], skipCounts: {}, planSha256: 'abc' } as unknown as Plan;

afterEach(() => { vi.restoreAllMocks(); });

describe('the plan directory is created owner-only', () => {
  it('PRIVATE_DIR_MODE is 0700', () => { expect(PRIVATE_DIR_MODE).toBe(0o700); });
  it('writePlanFiles creates the out-dir with mode 0700 (recursive)', () => {
    const base = fs.mkdtempSync(path.join(os.homedir(), '.t2207-mode-'));
    const out = path.join(base, 'sub', 'out');
    const spy = vi.spyOn(fs, 'mkdirSync');
    try {
      writePlanFiles(out, 'prod', 'user-content', plan);
      expect(spy).toHaveBeenCalledWith(out, expect.objectContaining({ recursive: true, mode: 0o700 }));
      expect(fs.existsSync(path.join(out, 'plan-prod-user-content.json'))).toBe(true);
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });
  it.skipIf(process.platform === 'win32')('on POSIX the created directory really is 0700', () => {
    const base = fs.mkdtempSync(path.join(os.homedir(), '.t2207-mode-'));
    const out = path.join(base, 'out');
    try { writePlanFiles(out, 'prod', 'user-content', plan); expect(fs.statSync(out).mode & 0o777).toBe(0o700); }
    finally { fs.rmSync(base, { recursive: true, force: true }); }
  });
});
