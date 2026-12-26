// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3494: one decision for loading, navigating to and trusting the dev server.

import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { DEV_ORIGIN, devServerOrigin, isOwnNavigation } from '../devServer.js';

const unpackaged = { isPackaged: false };

describe('devServerOrigin', () => {
  it('is the dev origin only for a plain unpackaged run', () => {
    expect(devServerOrigin(unpackaged, ['electron', '.'], {})).toBe(DEV_ORIGIN);
    expect(devServerOrigin({ isPackaged: true }, [], {})).toBeNull();
  });

  it('is null in review mode and in viewer mode', () => {
    expect(devServerOrigin(unpackaged, ['electron', '.', '--review-mode'], {})).toBeNull();
    expect(devServerOrigin(unpackaged, [], { ELECTRON_REVIEW_MODE: '1' })).toBeNull();
    expect(devServerOrigin(unpackaged, ['--diagnostics-file=d.json'], {})).toBeNull();
    expect(devServerOrigin(unpackaged, ['--harvest-file=h.json'], {})).toBeNull();
  });
});

describe('isOwnNavigation', () => {
  it('allows our files always, and the dev origin only when the run uses it', () => {
    expect(isOwnNavigation('file:///app/index.html', null)).toBe(true);
    expect(isOwnNavigation(`${DEV_ORIGIN}/#diagnostics-window`, DEV_ORIGIN)).toBe(true);
    expect(isOwnNavigation(`${DEV_ORIGIN}/`, null)).toBe(false);
  });

  it('is not fooled by an address that only starts like the dev origin', () => {
    for (const url of ['http://localhost:5173.example.com/', 'http://localhost:51730/', 'http://localhost:5173@example.com/', 'not a url']) {
      expect(isOwnNavigation(url, DEV_ORIGIN)).toBe(false);
    }
  });
});

// main.ts cannot be imported under vitest, so the windows' use of the one decision is checked in the source.
describe('the main process asks devServer.ts', () => {
  const root = path.resolve(__dirname, '..');
  const sources = (fs.readdirSync(root, { recursive: true }) as string[])
    .filter(f => /\.c?ts$/.test(f) && !f.includes('__tests__') && f !== 'devServer.ts');

  it('no other file loads the dev server by its address, or decides from isPackaged alone', () => {
    expect(sources).toContain('main.ts');
    for (const file of sources) {
      const code = fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
      expect(code, file).not.toContain('localhost:5173');
      expect(code, file).not.toMatch(/isDev\s*=\s*!app\.isPackaged/);
    }
  });
});
