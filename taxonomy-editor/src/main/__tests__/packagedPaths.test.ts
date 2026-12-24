// t/3153: a packed app has no repo around it. These pin where the page is loaded from, and that every folder
// the main process reads under PROJECT_ROOT is either shipped by electron-builder.yml or listed here as not shipped.
// aipack-exempt: names .aitriad.json in a list of paths that are not shipped; reads no AI data.
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { describe, expect, it } from 'vitest';
import { rendererIndexPath } from '../rendererIndex.js';
import { isTrustedSenderFrame } from '../trustedSender.js';

const mainDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const teDir = path.resolve(mainDir, '..', '..');

/** Read under PROJECT_ROOT and not in the installer today. Take a line out when it ships; add one only with a reason. */
const NOT_SHIPPED: Record<string, string> = {
  '.aitriad.json': 'optional config; defaults apply without it',
  '..': 'fallback for a PROJECT_ROOT of taxonomy-editor/, a checkout only',
  'scripts': 'PowerShell and Python: the installer work of t/3144 (S11)',
  'taxonomy-editor': 'the op-ed shim (refused with a message, t/3153) and the dev-only page path',
  'research': 'research prompts, a checkout only',
  'tools': 'flight recorder viewer, a checkout only',
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(path.join(dir, e.name));
    return e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [];
  });
}

/** The literal leading segments of each path.join/resolve(PROJECT_ROOT, ...) in the main process. */
function readPaths(): string[] {
  const calls = /path\.(?:join|resolve)\(\s*PROJECT_ROOT\s*,((?:\s*'[^']*'\s*,?)+)/g;
  return sources(mainDir).flatMap((file) => [...fs.readFileSync(file, 'utf-8').matchAll(calls)]
    .map((m) => [...m[1].matchAll(/'([^']*)'/g)].map((s) => s[1]).join('/')));
}

const shipped = [...fs.readFileSync(path.join(teDir, 'electron-builder.yml'), 'utf-8')
  .split(/^extraResources:/m)[1].split(/^\S/m)[0].matchAll(/to:\s*"([^"]+)"/g)].map((m) => m[1].replace(/\/$/, ''));

const covered = (read: string, entry: string) => read === entry || read.startsWith(`${entry}/`);

describe('packed app paths (t/3153)', () => {
  it('loads the page from inside the app bundle when packed, and from the checkout otherwise', () => {
    const bundle = path.join('install', 'resources', 'app.asar');
    expect(rendererIndexPath({ isPackaged: true, getAppPath: () => bundle }, 'repo'))
      .toBe(path.join(bundle, 'dist', 'renderer', 'index.html'));
    expect(rendererIndexPath({ isPackaged: false, getAppPath: () => bundle }, 'repo'))
      .toBe(path.join('repo', 'taxonomy-editor', 'dist', 'renderer', 'index.html'));
  });

  // main.ts builds the trusted page from the same function, so only the exact packed page may call the main process.
  it('lets only the exact packed page call the main process', () => {
    const app = { isPackaged: true, getAppPath: () => path.resolve('install', 'resources', 'app.asar') };
    const index = rendererIndexPath(app, 'repo');
    const pages = { indexFileUrl: pathToFileURL(index).href, devOrigin: null };
    const trusted = (url: string) => isTrustedSenderFrame({ url, parent: null }, pages);
    expect(trusted(`${pathToFileURL(index).href}#debate-window`)).toBe(true);
    for (const other of [
      path.join(path.dirname(index), 'other.html'),
      path.join(app.getAppPath(), 'index.html'),
      path.join(path.dirname(app.getAppPath()), 'taxonomy-editor', 'dist', 'renderer', 'index.html'), // the old, wrong place
      path.resolve('elsewhere', 'app.asar', 'dist', 'renderer', 'index.html'),
    ]) expect(trusted(pathToFileURL(other).href), other).toBe(false);
  });

  it('ships the op-ed prompts and the calibration settings', () => {
    expect(shipped).toEqual(expect.arrayContaining(['lib/oped/prompts', 'lib/debate/calibration-config.json']));
  });

  it('every folder read under PROJECT_ROOT is shipped, or listed as not shipped', () => {
    const reads = readPaths();
    expect(reads.length).toBeGreaterThan(5); // the scan still finds the reads
    const unaccounted = reads.filter((r) => !shipped.some((s) => covered(r, s)) && !Object.keys(NOT_SHIPPED).some((n) => covered(r, n)));
    expect(unaccounted).toEqual([]);
  });
});
