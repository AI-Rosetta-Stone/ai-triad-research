// @vitest-environment node
// t/2553: resolveDataPath and resolveStatePath resolve INSIDE their root (storage/containedSubPath.ts) or throw PATH_NOT_CONTAINED; the root itself stays valid.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resolveDataPath, resolveStatePath, getDataRoot, getStateRoot } from '../config.js';

let dataDir = '';
let stateDir = '';
const saved = { d: process.env.AI_TRIAD_DATA_ROOT, s: process.env.AI_TRIAD_STATE_ROOT };

beforeAll(() => {
  dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-data-')));
  stateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-state-')));
  process.env.AI_TRIAD_DATA_ROOT = dataDir;
  process.env.AI_TRIAD_STATE_ROOT = stateDir;
});
afterAll(() => {
  for (const [k, v] of [['AI_TRIAD_DATA_ROOT', saved.d], ['AI_TRIAD_STATE_ROOT', saved.s]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const CASES: Array<[string, (p: string) => string, () => string]> = [
  ['resolveDataPath', resolveDataPath, getDataRoot],
  ['resolveStatePath', resolveStatePath, getStateRoot],
];

describe.each(CASES)('%s (t/2553)', (_name, resolve, root) => {
  it('a relative path resolves under the root, byte for byte as before', () => {
    expect(resolve('users/u1/debates')).toBe(path.resolve(root(), 'users/u1/debates'));
    expect(resolve('a/./b')).toBe(path.resolve(root(), 'a/b'));
  });
  it('an absolute path INSIDE the root is returned as it is', () => {
    const inside = path.join(root(), 'x', 'y.json');
    expect(resolve(inside)).toBe(inside);
  });
  it('the root itself stays valid: empty, dot and a path that comes back to it', () => {
    expect(resolve('.')).toBe(path.resolve(root()));
    expect(resolve('a/..')).toBe(path.resolve(root()));
    expect(resolve('')).toBe(path.resolve(root()));
    expect(resolve(root())).toBe(path.resolve(root())); // the absolute spelling of the root (ServerStorage p/52#350)
  });
  it('an escape, an absolute path outside the root, a drive or UNC path and a NUL byte throw PATH_NOT_CONTAINED (400)', () => {
    for (const bad of ['../x', 'a/../../x', path.resolve(os.tmpdir(), 'elsewhere', 'f.json'), 'C:\\Windows\\x', '\\\\srv\\share\\x', 'a\u0000b']) {
      expect(() => resolve(bad), bad).toThrow(expect.objectContaining({ code: 'PATH_NOT_CONTAINED', httpStatus: 400 }));
    }
  });
});
