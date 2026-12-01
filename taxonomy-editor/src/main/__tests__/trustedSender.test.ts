// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/969: the pure sender check. No electron. */

import { describe, it, expect } from 'vitest';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { isTrustedSenderFrame, senderOriginForLog, type TrustedPages } from '../trustedSender.js';

const INDEX = path.join(os.tmpdir(), 'app', 'taxonomy-editor', 'dist', 'renderer', 'index.html');
const INDEX_URL = pathToFileURL(INDEX).href;
const DEV: TrustedPages = { indexFileUrl: INDEX_URL, devOrigin: 'http://localhost:5173' };
const PACKED: TrustedPages = { indexFileUrl: INDEX_URL, devOrigin: null };
const top = (url: string) => ({ url, parent: null });

describe('isTrustedSenderFrame: the packed page', () => {
  it('accepts the index.html file URL, with or without a hash or query', () => {
    for (const u of [INDEX_URL, `${INDEX_URL}#diagnostics-window`, `${INDEX_URL}?x=1#h`]) {
      expect(isTrustedSenderFrame(top(u), PACKED)).toBe(true);
    }
  });

  it('refuses another file under the same folder, a sibling folder and a different file name', () => {
    const dir = path.dirname(INDEX);
    for (const p of [path.join(dir, 'other.html'), path.join(dir, '..', 'index.html'), path.join(dir, 'assets', 'index.html')]) {
      expect(isTrustedSenderFrame(top(pathToFileURL(p).href), PACKED)).toBe(false);
    }
  });

  it('refuses a file URL on a remote/UNC host', () => {
    expect(isTrustedSenderFrame(top(`file://evil-host${new URL(INDEX_URL).pathname}`), PACKED)).toBe(false);
  });
});

describe('isTrustedSenderFrame: the dev page', () => {
  it('accepts exactly the dev origin when unpackaged, and refuses it when packed', () => {
    expect(isTrustedSenderFrame(top('http://localhost:5173/'), DEV)).toBe(true);
    expect(isTrustedSenderFrame(top('http://localhost:5173/#chat-window'), DEV)).toBe(true);
    expect(isTrustedSenderFrame(top('http://localhost:5173/'), PACKED)).toBe(false);
  });

  it('refuses look-alike origins (parsed, not prefix-matched)', () => {
    for (const u of [
      'http://localhost:5173.evil.example/',
      'http://localhost:51730/',
      'http://localhost:5174/',
      'https://localhost:5173/',
      'http://localhost:5173@evil.example/',
      'http://user:pw@localhost:5173/',
      'http://127.0.0.1:5173/',
      'http://localhost:5173/../etc',
      'http://localhost:5173/other',
    ]) {
      expect(isTrustedSenderFrame(top(u), DEV), u).toBe(false);
    }
  });
});

describe('isTrustedSenderFrame: fail closed', () => {
  it('refuses a null or missing frame, a subframe and an unknown shape', () => {
    expect(isTrustedSenderFrame(null, DEV)).toBe(false);
    expect(isTrustedSenderFrame(undefined, DEV)).toBe(false);
    expect(isTrustedSenderFrame({ url: INDEX_URL, parent: {} }, DEV)).toBe(false);
    expect(isTrustedSenderFrame({ url: INDEX_URL, parent: undefined }, DEV)).toBe(false);
    expect(isTrustedSenderFrame({ url: 42 as unknown as string, parent: null }, DEV)).toBe(false);
  });

  it('refuses about:, data:, blob:, javascript:, https:, an empty URL and garbage', () => {
    for (const u of ['about:blank', 'data:text/html,hi', 'blob:http://localhost:5173/abc', 'javascript:alert(1)', 'https://example.com/', '', 'not a url', '//localhost:5173/']) {
      expect(isTrustedSenderFrame(top(u), DEV), u).toBe(false);
    }
  });
});

describe('senderOriginForLog', () => {
  it('logs the origin only, never a file path or query', () => {
    expect(senderOriginForLog(top('https://evil.example/a/b?token=1'))).toBe('https://evil.example');
    expect(senderOriginForLog(top(`${INDEX_URL}?secret=1`))).toBe('file:');
    expect(senderOriginForLog(null)).toBe('(no frame)');
    expect(senderOriginForLog(top('garbage'))).toBe('(unparseable)');
  });
});
