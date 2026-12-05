// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureSnapshot } from './history.js';
import { DEFAULT_RELEVANCE_THRESHOLD } from '../constants.js';

// t/1262: the parameter-history snapshot reports the relevance threshold the selector reads.
const dirs: string[] = [];
function configWith(json: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  dirs.push(dir);
  const p = path.join(dir, 'calibration-config.json');
  fs.writeFileSync(p, JSON.stringify(json));
  return p;
}
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('captureSnapshot relevance_threshold', () => {
  it('is the config relevance.embedding_threshold', () => {
    expect(captureSnapshot(configWith({ relevance: { embedding_threshold: 0.48 } })).relevance_threshold).toBe(0.48);
  });
  it('follows a changed config value', () => {
    expect(captureSnapshot(configWith({ relevance: { embedding_threshold: 0.51 } })).relevance_threshold).toBe(0.51);
  });
  it('falls back to the default when the config has none or is missing', () => {
    expect(captureSnapshot(configWith({})).relevance_threshold).toBe(DEFAULT_RELEVANCE_THRESHOLD);
    expect(captureSnapshot(path.join(os.tmpdir(), 'no-such-dir', 'x.json')).relevance_threshold).toBe(DEFAULT_RELEVANCE_THRESHOLD);
  });
  it('matches the shipped calibration-config.json by default', () => {
    const shipped = JSON.parse(fs.readFileSync(new URL('../calibration-config.json', import.meta.url), 'utf-8'));
    expect(captureSnapshot().relevance_threshold).toBe(shipped.relevance.embedding_threshold);
  });
});
