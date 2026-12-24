// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3153: does the packed app show its page when it is NOT inside a checkout? It copies the unpacked build to a
// temp folder (resolveRepoRootForApp walks up from the app, so inside the repo it finds the repo's files and
// hides a missing one), launches it, and passes when the main window's page is the one in app.asar and it has
// drawn something. Exit 0 = pass, 1 = fail, 2 = could not run (no verdict: never read it as a pass).
//
// Run: node scripts/packed-window-check.mjs --unpacked release/linux-unpacked   (on Linux under xvfb-run)

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const teDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HELPERS = new Set(['chrome-sandbox', 'chrome_crashpad_handler']);

function cannotRun(why) {
  console.error(`packed-window-check: NO VERDICT: ${why}`);
  process.exit(2);
}

function executableIn(dir) {
  const found = readdirSync(dir).filter((name) => {
    const stat = statSync(join(dir, name));
    if (!stat.isFile() || HELPERS.has(name)) return false;
    return process.platform === 'win32' ? name.toLowerCase().endsWith('.exe') : !name.includes('.') && (stat.mode & 0o111) !== 0;
  });
  if (found.length !== 1) cannotRun(`expected one app executable in ${dir}, found ${found.length}`);
  return found[0];
}

function assertOutsideAnyCheckout(dir) {
  for (let at = dir; at !== dirname(at); at = dirname(at)) {
    if (existsSync(join(at, '.aitriad.json')) || existsSync(join(at, 'scripts', 'AITriad'))) cannotRun(`${at} looks like a checkout`);
  }
}

const flag = process.argv.indexOf('--unpacked');
const unpacked = flag > 0 ? resolve(process.argv[flag + 1] ?? '') : '';
if (!unpacked || !existsSync(unpacked)) cannotRun('pass --unpacked <the electron-builder --dir output>');

const work = mkdtempSync(join(tmpdir(), 'packed-window-'));
let app;
let verdict;
try {
  assertOutsideAnyCheckout(work);
  const install = join(work, 'app');
  cpSync(unpacked, install, { recursive: true, verbatimSymlinks: true });
  const dataRoot = join(work, 'data');
  // The two folders the app requires, each with something in it: without them it stops on an error box.
  for (const name of ['taxonomy', 'dictionary']) {
    mkdirSync(join(dataRoot, name), { recursive: true });
    writeFileSync(join(dataRoot, name, 'placeholder.json'), '{}');
  }
  const page = pathToFileURL(join(install, 'resources', 'app.asar', 'dist', 'renderer', 'index.html')).href;
  // No keys or tokens: only what a desktop process needs to start.
  const keep = ['PATH', 'HOME', 'DISPLAY', 'XAUTHORITY', 'SystemRoot', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE'];
  const env = Object.fromEntries(keep.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
  const { _electron: electron } = createRequire(join(teDir, 'package.json'))('@playwright/test');
  const args = [`--user-data-dir=${join(work, 'profile')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  app = await electron.launch({ executablePath: join(install, executableIn(install)), args, env: { ...env, AI_TRIAD_DATA_ROOT: dataRoot }, timeout: 120_000 });
  const win = await app.firstWindow({ timeout: 60_000 });
  let drawn = false;
  try {
    await win.waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0, null, { timeout: 60_000 });
    drawn = true;
  } catch (err) {
    console.error(`packed-window-check: the page drew nothing: ${String(err.message).split('\n')[0]}`);
  }
  const url = win.url().split('#')[0];
  verdict = drawn && url.toLowerCase() === page.toLowerCase();
  console.log(`packed-window-check: ${verdict ? 'PASS' : 'FAIL'}: window shows ${url}; expected ${page}; drawn=${drawn}`);
} catch (err) {
  // Playwright's launch never returns when the first page fails to load, so that failure arrives here. The
  // app's own log line is in the error's call log: it is the fault this check is for, not a missing verdict.
  const failed = /\[main\] Failed to load: -\d+ ERR_\w+/.exec(String(err.message));
  if (failed) {
    verdict = false;
    console.error(`packed-window-check: FAIL: ${failed[0]}; expected the page inside app.asar`);
    console.error(String(err.message));
  } else {
    console.error(`packed-window-check: NO VERDICT: ${err.stack ?? err}`);
  }
} finally {
  await app?.close().catch((err) => console.error(`packed-window-check: WARN the app did not close: ${err.message}`));
  try {
    rmSync(work, { recursive: true, force: true });
  } catch (err) {
    console.error(`packed-window-check: WARN ${work} was not removed: ${err.message}`);
  }
}
process.exit(verdict === undefined ? 2 : verdict ? 0 : 1);
