// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2715 (Design decision (a)): a refused topic address serves the web client's document with the SAME status as before; api/ paths and non-document requests keep their JSON.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { isDocumentRequest, refuseUnknownTopic, refuseUnavailableTopic } from '../topicRefusalDocument.js';

const INDEX = '<!doctype html><html><body><div id="root"></div></body></html>';
let dir = '';
let emptyDir = '';
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-doc-'));
  fs.writeFileSync(path.join(dir, 'index.html'), INDEX);
  emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'refusal-none-'));
});

function req(method: string, url: string, accept?: string): http.IncomingMessage {
  return { method, url, headers: accept === undefined ? {} : { accept } } as unknown as http.IncomingMessage;
}
function run(fn: (res: http.ServerResponse) => void): { status: number; headers: Record<string, string>; body: string | undefined } {
  const out = { status: 0, headers: {} as Record<string, string>, body: undefined as string | undefined };
  const res = {
    writeHead(s: number, h: Record<string, string>) { out.status = s; out.headers = h; },
    end(b?: string | Buffer) { out.body = b === undefined ? undefined : b.toString(); },
  } as unknown as http.ServerResponse;
  fn(res);
  return out;
}
const HTML = 'text/html,application/xhtml+xml';

describe('isDocumentRequest (t/2715)', () => {
  it.each([
    ['GET', '/t/nope/', HTML, true], ['HEAD', '/t/nope/', HTML, true], ['GET', '/', HTML, true], ['GET', '/t/nope/some/page?x=1', HTML, true],
    ['GET', '/t/nope/', undefined, false], ['GET', '/t/nope/', 'application/json', false], ['POST', '/t/nope/', HTML, false],
    ['GET', '/t/nope/api/topic', HTML, false], ['GET', '/api/topic', HTML, false], ['GET', '/t/nope/api', HTML, false],
  ] as const)('%s %s accept=%s -> %s', (method, url, accept, expected) => {
    expect(isDocumentRequest(req(method, url, accept))).toBe(expected);
  });
});

describe('the refused topic address serves the client document with the same status (t/2715)', () => {
  it('unknown topic: 404 with the client document, no store, and nothing of the topic in it', () => {
    const o = run((res) => refuseUnknownTopic(req('GET', '/t/nope/', HTML), res, dir));
    expect(o.status).toBe(404);
    expect(o.headers['Content-Type']).toContain('text/html');
    expect(o.headers['Cache-Control']).toBe('no-store');
    expect(o.headers['Vary']).toBe('Accept'); // a shared cache must not swap the document and the JSON answers of one address
    expect(o.body).toBe(INDEX);
    expect(o.body).not.toContain('nope');
  });
  it('a closed topic and an unknown one are byte for byte the same (they go through one function)', () => {
    const a = run((res) => refuseUnknownTopic(req('GET', '/t/nope/', HTML), res, dir));
    const b = run((res) => refuseUnknownTopic(req('GET', '/', HTML), res, dir));
    expect(b).toEqual(a);
  });
  it('unavailable topic: 503 with Retry-After and the client document', () => {
    const o = run((res) => refuseUnavailableTopic(req('GET', '/', HTML), res, dir));
    expect(o.status).toBe(503);
    expect(o.headers['Retry-After']).toBeDefined();
    expect(o.body).toBe(INDEX);
  });
  it('a HEAD request gets the status and headers, no body', () => {
    const o = run((res) => refuseUnknownTopic(req('HEAD', '/t/nope/', HTML), res, dir));
    expect(o.status).toBe(404); expect(o.body).toBeUndefined();
  });
  it('an api/ path or a non-document request keeps the fixed JSON', () => {
    for (const r of [req('GET', '/t/nope/api/topic', HTML), req('GET', '/t/nope/', 'application/json'), req('GET', '/t/nope/')]) {
      const o = run((res) => refuseUnknownTopic(r, res, dir));
      expect(o.status).toBe(404); expect(o.headers['Content-Type']).toBe('application/json'); expect(o.headers['Vary']).toBe('Accept'); expect(JSON.parse(o.body!)).toEqual({ error: 'Unknown topic' });
    }
    const u = run((res) => refuseUnavailableTopic(req('GET', '/t/x/api/topic', HTML), res, dir));
    expect(u.status).toBe(503); expect(JSON.parse(u.body!)).toEqual({ error: 'Topic unavailable' });
  });
  it('with no client build the answer falls back to the fixed JSON, never an error', () => {
    const o = run((res) => refuseUnknownTopic(req('GET', '/t/nope/', HTML), res, emptyDir));
    expect(o.status).toBe(404); expect(JSON.parse(o.body!)).toEqual({ error: 'Unknown topic' });
  });
});
