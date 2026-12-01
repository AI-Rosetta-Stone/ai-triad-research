// @vitest-environment node

/**
 * t/926 (Diagnostics): a request body that stops arriving because the client went away is a CLIENT abort, logged once at warn
 * with the numbers (content_length, bytes_read, duration_ms, headers_sent), never at error level. Tested against a REAL
 * http server and a client that really destroys its socket mid-body; the handler is the same try/catch shape as server.ts's
 * request handler, and a wiring pin checks that server.ts has it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import type { AddressInfo } from 'net';
import { readBody, isClientAborted, isClientAbortError, logClientAborted, ClientAbortedError } from '../requestBody.js';
import { log } from '../logger.js';

let server: http.Server;
let base: { port: number };
let outcome: { kind: 'done' | 'aborted' | 'other'; body?: unknown; err?: unknown };
let settled: () => void;
let waitSettled: Promise<void>;

beforeEach(async () => {
  waitSettled = new Promise<void>((r) => { settled = r; });
  outcome = { kind: 'other' };
  server = http.createServer(async (req, res) => {
    try {
      outcome = { kind: 'done', body: await readBody(req) };
      res.end('ok');
    } catch (err) {
      if (isClientAborted(err)) { logClientAborted(err, req.method, '/api/debates', res.headersSent); outcome = { kind: 'aborted', err }; }
      else { log.server.error({ err }, 'Error handling request'); outcome = { kind: 'other', err }; }
    }
    settled();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = { port: (server.address() as AddressInfo).port };
});
afterEach(async () => { vi.restoreAllMocks(); await new Promise<void>((r) => server.close(() => r())); });

/** Open a PUT, write `sent` bytes of a body that declares `declared` bytes (or is chunked when null), then destroy the socket. */
function abortMidBody(declared: number | null, sent: number): Promise<void> {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: base.port, method: 'PUT', path: '/api/debates', headers: declared === null ? { 'Transfer-Encoding': 'chunked' } : { 'Content-Length': String(declared) } });
    req.on('error', () => undefined);
    req.on('close', () => resolve());
    req.write('x'.repeat(sent), () => { setTimeout(() => req.destroy(), 20); });
  });
}

describe('a client that goes away mid-body (real socket)', () => {
  it('is one warn client_aborted with content_length, bytes_read, duration_ms and headers_sent, and no error line', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined as never);
    const error = vi.spyOn(log.server, 'error').mockImplementation(() => undefined as never);
    await abortMidBody(1000, 300);
    await waitSettled;
    expect(outcome.kind).toBe('aborted');
    expect(error).not.toHaveBeenCalled();
    const lines = warn.mock.calls.filter(c => (c[0] as { event?: string })?.event === 'client_aborted');
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toMatchObject({ event: 'client_aborted', method: 'PUT', route: '/api/debates', content_length: 1000, bytes_read: 300, headers_sent: false });
    const f = lines[0][0] as { duration_ms: number; cause?: string };
    expect(f.duration_ms).toBeGreaterThanOrEqual(0);
    expect(typeof f.cause === 'string' || f.cause === undefined).toBe(true);
  });

  it('a chunked body (no Content-Length) reports content_length null and the bytes that arrived', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined as never);
    await abortMidBody(null, 128);
    await waitSettled;
    expect(outcome.kind).toBe('aborted');
    const line = warn.mock.calls.find(c => (c[0] as { event?: string })?.event === 'client_aborted')![0] as { content_length: number | null; bytes_read: number };
    expect(line.content_length).toBeNull();
    expect(line.bytes_read).toBe(128);
  });

  it('carries numbers only: no part of the body is in the log line', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined as never);
    await abortMidBody(1000, 64);
    await waitSettled;
    expect(JSON.stringify(warn.mock.calls)).not.toContain('xxxx');
  });
});

describe('everything else is unchanged', () => {
  it('a complete body is read and parsed', async () => {
    await new Promise<void>((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: base.port, method: 'PUT', path: '/api/debates', headers: { 'Content-Type': 'application/json' } }, (r) => { r.resume(); r.on('end', resolve); });
      req.end(JSON.stringify({ id: 'd1' }));
    });
    expect(outcome).toMatchObject({ kind: 'done', body: { id: 'd1' } });
  });

  it('a non-client stream error is rethrown as is, not turned into a client abort', async () => {
    const stream = Object.assign(new Readable({ read() { this.destroy(Object.assign(new Error('disk exploded'), { code: 'EIO' })); } }), { headers: {} });
    await expect(readBody(stream as never)).rejects.toMatchObject({ code: 'EIO', message: 'disk exploded' });
    await expect(readBody(stream as never)).rejects.not.toBeInstanceOf(ClientAbortedError);
  });

  it('classifies the three client-abort shapes and nothing else', () => {
    expect(isClientAbortError(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))).toBe(true);
    expect(isClientAbortError(Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }))).toBe(true);
    expect(isClientAbortError(new Error('aborted'))).toBe(true);
    expect(isClientAbortError(Object.assign(new Error('boom'), { code: 'EIO' }))).toBe(false);
    expect(isClientAbortError(Object.assign(new Error('Request body too large'), { statusCode: 413 }))).toBe(false);
    expect(isClientAbortError(null)).toBe(false);
  });
});

describe('server.ts wiring (t/926)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf8');

  it('reads the body through requestBody.ts and logs a client abort before anything else in the catch', () => {
    expect(src).toMatch(/from '\.\/requestBody\.js'/);
    expect(src).not.toMatch(/async function readBody/);
    const catchAt = src.indexOf('if (isClientAborted(err))');
    expect(catchAt).toBeGreaterThan(-1);
    expect(catchAt).toBeLessThan(src.indexOf("message: `Unhandled error in ${route.routePath}`"));
    expect(src).toMatch(/logClientAborted\(err, req\.method, route\.routePath, res\.headersSent\); return;/);
  });
});
