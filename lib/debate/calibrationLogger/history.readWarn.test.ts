// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';

// t/1262 (Quality's surviving fault): an unreadable config makes captureSnapshot fall back to the
// hard-coded defaults, and that fallback must be logged as a WARN that names the file.
const records: Array<{ level?: string; message?: string; type?: string }> = [];
vi.mock('../../flight-recorder/index.js', async (orig) => {
  const mod = await orig<typeof import('../../flight-recorder/index.js')>();
  return { ...mod, getGlobalRecorder: () => ({ record: (e: { level?: string; message?: string; type?: string }) => { records.push(e); } }) };
});

import { captureSnapshot } from './history.js';

afterEach(() => { records.length = 0; });

describe('captureSnapshot read failure', () => {
  it('WARNs, names the file, and still returns the defaults', () => {
    const missing = path.join(os.tmpdir(), 'no-such-dir-t1262', 'calibration-config.json');
    const snap = captureSnapshot(missing);
    expect(snap.argumentation_exit).toBe(0.65);
    const warn = records.find(r => r.level === 'warn' && r.message?.includes('t/1262'));
    expect(warn).toBeDefined();
    expect(warn!.message).toContain('no-such-dir-t1262');
  });
  it('does not WARN when the config reads', () => {
    captureSnapshot();
    expect(records.filter(r => r.message?.includes('t/1262'))).toHaveLength(0);
  });
});
