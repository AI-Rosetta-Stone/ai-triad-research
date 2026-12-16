// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// Binds real loopback HTTP servers and drives node:http/node:dns — the suite's
// default jsdom environment cannot host either.

import * as http from 'node:http';
import { promises as dnsPromises } from 'node:dns';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

// contentSanitizerCore imports decode-named-character-reference which only exists in
// taxonomy-editor/node_modules (not root). Mock it here so url-fetch tests don't
// depend on the taxonomy-editor install; sanitization behavior is tested in the
// server's own sanitizer test suite.
vi.mock('../sanitize/contentSanitizerCore.js', () => ({
  sanitizeText: (s: string) => s,
}));
import { fetchUrlForPrompt, fetchUrlForPromptBinary, isPrivateIp, normalizeIp, refusedHop } from './fetchUrlForPrompt.js';

// All happy-path tests override checkAddress to allow 127.0.0.1 (our test server).
// SSRF tests use the default isPrivateIp so 127.0.0.1 is naturally blocked.
const ALLOW_ALL: (ip: string) => boolean = () => false;

// ── Test server helpers ────────────────────────────────────────────────────

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

function startServer(handler: Handler): Promise<{ url: string; server: http.Server }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, server });
    });
    server.on('error', reject);
  });
}

function stopServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve())));
}

// ── normalizeIp unit tests (TL change #4) ─────────────────────────────────

describe('normalizeIp', () => {
  it('passes through plain IPv4 unchanged', () => {
    expect(normalizeIp('192.168.1.1')).toBe('192.168.1.1');
  });

  it('normalizes dotted-decimal mapped IPv6 to IPv4', () => {
    expect(normalizeIp('::ffff:192.168.1.1')).toBe('192.168.1.1');
    expect(normalizeIp('::FFFF:10.0.0.1')).toBe('10.0.0.1');
  });

  it('normalizes hex-word mapped IPv6 to IPv4', () => {
    // ::ffff:c0a8:0101 → 192.168.1.1
    expect(normalizeIp('::ffff:c0a8:0101')).toBe('192.168.1.1');
    // ::ffff:7f00:0001 → 127.0.0.1
    expect(normalizeIp('::ffff:7f00:0001')).toBe('127.0.0.1');
  });

  it('leaves non-mapped IPv6 unchanged', () => {
    expect(normalizeIp('::1')).toBe('::1');
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8::1');
  });
});

// ── isPrivateIp unit tests (TL change #4 — via normalizeIp) ───────────────

describe('isPrivateIp', () => {
  it('blocks loopback', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('127.255.255.255')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
  });

  it('blocks RFC-1918 ranges', () => {
    expect(isPrivateIp('10.0.0.1')).toBe(true);
    expect(isPrivateIp('172.16.0.1')).toBe(true);
    expect(isPrivateIp('172.31.255.255')).toBe(true);
    expect(isPrivateIp('192.168.0.1')).toBe(true);
  });

  it('blocks link-local / metadata endpoint', () => {
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('169.254.0.1')).toBe(true);
  });

  it('blocks CGNAT 100.64/10', () => {
    expect(isPrivateIp('100.64.0.1')).toBe(true);
    expect(isPrivateIp('100.127.255.255')).toBe(true);
  });

  it('allows public IPs', () => {
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('1.1.1.1')).toBe(false);
    expect(isPrivateIp('93.184.216.34')).toBe(false);
  });

  it('blocks IPv4-mapped IPv6 loopback after normalization', () => {
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIp('::ffff:7f00:0001')).toBe(true);
  });

  it('blocks IPv4-mapped IPv6 RFC-1918 after normalization', () => {
    expect(isPrivateIp('::ffff:c0a8:0101')).toBe(true);  // 192.168.1.1
    expect(isPrivateIp('::ffff:10.0.0.1')).toBe(true);
  });

  // t/467 (TL request via TaxonomyServer): multicast, reserved and IPv4-compatible ranges are blocked.
  it('blocks multicast 224.0.0.0/4 and reserved 240.0.0.0/4', () => {
    expect(isPrivateIp('224.0.0.1')).toBe(true);
    expect(isPrivateIp('239.255.255.255')).toBe(true);
    expect(isPrivateIp('240.0.0.1')).toBe(true);
    expect(isPrivateIp('223.255.255.255')).toBe(false);
  });

  it('blocks IPv4-compatible ::/96 addresses (dotted and hex tails)', () => {
    expect(isPrivateIp('::127.0.0.1')).toBe(true);
    expect(isPrivateIp('::8.8.8.8')).toBe(true);
    expect(isPrivateIp('::0:1')).toBe(true);
    expect(isPrivateIp('::7f00:1')).toBe(true);
  });

  it('keeps global IPv6 unblocked', () => {
    expect(isPrivateIp('2001:4860:4860::8888')).toBe(false);
  });

  // t/2208 (Security t/2121 p/102#826): tunnelling and reserved IPv6 prefixes that carry or hide another address.
  it.each([
    ['2002::/16 (6to4)', ['2002::', '2002:808:808::1', '2002:7f00:1::', '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '2002:0000::1', '2002:A00:1::1']],
    ['2001::/32 (Teredo)', ['2001::', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:0000::1', '2001:0:0:0:0:0:0:1', '2001::1', '2001:0:ffff:ffff:ffff:ffff:ffff:ffff']],
    ['fe80::/10 (link-local, past fe80::) and fec0::/10 (site-local)', ['fe90::1', 'febf::1', 'fe80:0:0:0:1::1', 'fec0::1', 'fec0::', 'fed0::1', 'feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'FEC0::1', 'fef0:0:0:1::5']],
    ['100::/64 (discard)', ['100::', '100::1', '100:0:0:0:ffff:ffff:ffff:ffff', '0100::1', '100:0:0:0::2']],
  ])('blocks %s', (_name, addrs) => { for (const a of addrs) expect(isPrivateIp(a), a).toBe(true); });

  it('does not block the public addresses next to those prefixes', () => {
    for (const a of [
      '2001:1::1', '2001:4860:4860::8888', '2001:db8::1' /* documentation range: not in this change */, '2003::1', '2001:ffff::1', '2600:1f18::1', '2606:4700:4700::1111',
      '2000::1', 'fe7f::1' /* fe80::/10 ends at febf; fe7f is below it */, '100:0:0:1::1', '101::1', '1::1', '200::1', '2a00:1450:4001:81b::200e', '8.8.8.8',
    ]) expect(isPrivateIp(a), a).toBe(false);
  });

  it('text that is not a complete IPv6 address is never taken for a blocked prefix (a lookup does not return it)', () => {
    for (const a of ['2002:1:2', '2002:1:2:3:4:5:6:7:8', 'fec0:1:2:3:4:5:6:7::', '2001:0::0::1', 'fec0:zz::1', '2002:1:2:3:4:5:6']) expect(isPrivateIp(a), a).toBe(false);
  });
});

// ── fetchUrlForPrompt integration tests ───────────────────────────────────

describe('fetchUrlForPrompt', () => {
  let server: http.Server | undefined;
  let baseUrl: string;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  // ── IP pinning / DNS-rebind defense (TL change #2) ────────────────────

  it('connects to the validated IP instead of re-resolving the hostname', async () => {
    ({ url: baseUrl, server } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`host=${req.headers.host}`);
    }));
    const { port } = new URL(baseUrl);

    // `.invalid` is reserved by RFC 2606 and never resolves. The only way this
    // request can succeed is if the transport connects to the address returned
    // by the pre-flight lookup rather than resolving the hostname again at
    // connect time — which is exactly what closes the rebind TOCTOU window.
    vi.spyOn(dnsPromises, 'lookup').mockResolvedValue(
      [{ address: '127.0.0.1', family: 4 }] as never,
    );

    const result = await fetchUrlForPrompt(`http://pinned.invalid:${port}/`, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Host header carries the original hostname AND the non-default port.
    expect(result.text).toContain(`host=pinned.invalid:${port}`);
  });

  // ── rawBody passthrough (server markitdown path, t/720) ───────────────

  it('returns the body verbatim when rawBody is set', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Raw</title></head><body><p>Hello <b>world</b></p></body></html>');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL, rawBody: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain('<b>world</b>'); // markup preserved for the converter
    expect(result.title).toBe('Raw');
  });

  it('still applies the SSRF block when rawBody is set', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('should not reach');
    }));
    const result = await fetchUrlForPrompt(baseUrl, { rawBody: true }); // default checkAddress
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('ssrf-blocked');
  });

  // ── Happy path ────────────────────────────────────────────────────────

  it('fetches plain text and returns trimmed content', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('  Hello world  ');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain('Hello world');
    expect(result.finalUrl).toBe(baseUrl);
    expect(result.truncated).toBe(false);
  });

  it('fetches HTML, extracts title and strips tags', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Test Page</title></head><body><p>Hello <b>world</b></p></body></html>');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.title).toBe('Test Page');
    expect(result.text).toContain('Hello');
    expect(result.text).toContain('world');
    expect(result.text).not.toContain('<b>');
  });

  it('follows redirects and returns finalUrl', async () => {
    ({ url: baseUrl, server } = await startServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(301, { Location: '/dest' });
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('redirected');
      }
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.finalUrl).toContain('/dest');
    expect(result.text).toContain('redirected');
  });

  it('applies tokenBudget truncation', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ABCDEFGHIJ');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL, tokenBudget: 5 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe('ABCDE');
    expect(result.truncated).toBe(true);
  });

  // ── SSRF blocking ─────────────────────────────────────────────────────

  it('blocks loopback via default isPrivateIp (no checkAddress override)', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('should not reach');
    }));
    // No checkAddress override — 127.0.0.1 is blocked by default isPrivateIp
    const result = await fetchUrlForPrompt(baseUrl);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('ssrf-blocked');
  });

  it('blocks when injectable checkAddress returns true for resolved IP', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('blocked');
    }));
    // Inject a predicate that blocks everything regardless
    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: () => true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('ssrf-blocked');
  });

  // ── Bracketed IPv6 literal hosts (t/2208, interim for Node CVE-143943 until release AL) ──

  const IPV6_LITERALS = ['http://[::1]/', 'https://[2606:4700:4700::1111]/', 'https://[2606:4700:4700::1111]:8443/x?y=1', 'http://[::ffff:8.8.8.8]/', 'http://[2001:db8::1]/', 'https://[fe80::1]/'];

  it.each(IPV6_LITERALS)('refuses the bracketed IPv6 literal %s as ssrf-blocked, before any DNS lookup or request', async (url) => {
    const lookup = vi.spyOn(dnsPromises, 'lookup');
    try {
      // an allow-everything checkAddress: the refusal must not depend on the address check
      const result = await fetchUrlForPrompt(url, { checkAddress: () => false });
      expect(result).toEqual({ ok: false, reason: 'ssrf-blocked' });
      expect(lookup).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); }
  });

  it.each(IPV6_LITERALS)('the binary path refuses %s too', async (url) => {
    const result = await fetchUrlForPromptBinary(url, { checkAddress: () => false });
    expect(result).toEqual({ ok: false, reason: 'ssrf-blocked' });
  });

  it('a redirect to a bracketed IPv6 literal is refused on that hop', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(302, { Location: 'https://[2606:4700:4700::1111]/' });
      res.end();
    }));
    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: () => false });
    expect(result).toEqual({ ok: false, reason: 'ssrf-blocked' });
  });

  it('a hostname that merely contains colons or brackets in the path or query is not refused (http://localhost-ish host, [x] in the query)', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    }));
    const result = await fetchUrlForPrompt(`${baseUrl}/a[b]?q=[::1]`, { checkAddress: () => false });
    expect(result.ok).toBe(true);
  });

  // ── Error cases ───────────────────────────────────────────────────────

  it('returns http-error for non-2xx status', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('http-error');
    expect(result.status).toBe(404); // carried so callers can surface `HTTP 404`
  });

  it('returns unsupported-content for non-text content-type', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end('%PDF');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('unsupported-content');
  });

  it('returns too-many-redirects after redirect cap (TL change #5)', async () => {
    ({ url: baseUrl, server } = await startServer((req, res) => {
      // Always redirect to /next, regardless of path — infinite loop
      res.writeHead(302, { Location: `${baseUrl}/next` });
      res.end();
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL, maxRedirects: 2 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('too-many-redirects');
  });

  it('returns too-large when Content-Length exceeds maxBytes', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Length': '1000000',
      });
      res.end('x');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL, maxBytes: 100 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('too-large');
  });

  it('aborts mid-stream when body exceeds maxBytes (TL change #3)', async () => {
    // Server streams 200 bytes in two chunks of 150 each; maxBytes = 100
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      // No Content-Length — so the pre-check won't catch it; the streaming counter must
      res.write('A'.repeat(60));
      res.write('B'.repeat(60));
      res.end('C'.repeat(60));
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL, maxBytes: 100 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('too-large');
  });

  it('returns network for an invalid URL scheme', async () => {
    const result = await fetchUrlForPrompt('ftp://example.com/file', { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('network');
  });

  it('returns timeout when server hangs beyond timeoutMs', async () => {
    ({ url: baseUrl, server } = await startServer((_req, _res) => {
      // Never respond — simulate a hung server
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL, timeoutMs: 100 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('timeout');
  }, 5000);

  // Pinning test: </script\t\n bar> — end-tag with whitespace+attribute — must be stripped.
  // <\/script\s*> misses this (stops before "bar"); <\/script\b[^>]*> catches it.
  it('strips script/style end-tags that contain whitespace and attributes', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      // The close tag </script\t\n bar> has whitespace+attribute before >
      // If not stripped, "evil()" leaks into the prompt text
      res.end('<html><body>safe<script>evil()</script\t\n bar>end</body></html>');
    }));

    const result = await fetchUrlForPrompt(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).not.toContain('evil');
    expect(result.text).toContain('safe');
    expect(result.text).toContain('end');
  });
});

// ── fetchUrlForPromptBinary integration tests (t/3311) ─────────────────────
// The binary path is NEW; the tests above guard the TEXT path (both share fetchRawResponse).
// These assert the binary variant (a) returns raw bytes for content types the text path rejects,
// and (b) STILL enforces every SSRF/size/redirect control — incl. per-hop redirect re-validation.
describe('fetchUrlForPromptBinary', () => {
  let server: http.Server | undefined;
  let baseUrl: string;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  it('returns raw bytes + contentType for a PDF (bypasses the text-only content gate)', async () => {
    const pdfBytes = Buffer.from('%PDF-1.7\n%\xff\xff binary\x00\x01\x02', 'binary');
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end(pdfBytes);
    }));

    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Buffer.isBuffer(result.bytes)).toBe(true);
    expect(result.bytes.equals(pdfBytes)).toBe(true);   // bytes returned verbatim, not utf-8-mangled
    expect(result.contentType).toContain('application/pdf');
    expect(result.finalUrl).toBe(baseUrl);
  });

  it('STILL blocks loopback via default isPrivateIp (SSRF on the binary path)', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end('%PDF');
    }));
    const result = await fetchUrlForPromptBinary(baseUrl); // default checkAddress → 127.0.0.1 blocked
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('ssrf-blocked');
  });

  it('STILL blocks when injected checkAddress returns true', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end('%PDF');
    }));
    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: () => true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('ssrf-blocked');
  });

  it('RE-VALIDATES each redirect hop — a redirect target that fails the SSRF check is blocked (TL cond 1)', async () => {
    // checkAddress allows the first hop, blocks the second → proves the redirect target is
    // re-checked through the SSRF path, not just the initial URL (the classic SSRF-via-redirect bypass).
    let hop = 0;
    const blockSecondHop = (): boolean => ++hop >= 2;
    ({ url: baseUrl, server } = await startServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(302, { Location: '/internal' });
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        res.end('%PDF should not reach');
      }
    }));

    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: blockSecondHop });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('ssrf-blocked'); // the redirect hop was re-validated and blocked
    expect(hop).toBe(2);                         // SSRF check ran on BOTH the initial + redirect hop
  });

  it('STILL enforces the redirect cap', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(302, { Location: `${baseUrl}/next` });
      res.end();
    }));
    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: ALLOW_ALL, maxRedirects: 2 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('too-many-redirects');
  });

  it('STILL rejects via Content-Length precheck (too-large)', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': '1000000' });
      res.end('x');
    }));
    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: ALLOW_ALL, maxBytes: 100 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('too-large');
  });

  it('STILL aborts mid-stream when the binary body exceeds maxBytes (bounds size during accumulation)', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' }); // no Content-Length → streaming counter must catch it
      res.write('A'.repeat(60));
      res.write('B'.repeat(60));
      res.end('C'.repeat(60));
    }));
    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: ALLOW_ALL, maxBytes: 100 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('too-large');
  });

  it('carries the HTTP status on a non-2xx (403/404 distinguishable for callers)', async () => {
    ({ url: baseUrl, server } = await startServer((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/pdf' });
      res.end('denied');
    }));
    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('http-error');
    expect(result.status).toBe(403);
  });

  it('follows a redirect and reports finalUrl (binary happy path)', async () => {
    ({ url: baseUrl, server } = await startServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(301, { Location: '/doc.pdf' });
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        res.end(Buffer.from('%PDF-final'));
      }
    }));
    const result = await fetchUrlForPromptBinary(baseUrl, { checkAddress: ALLOW_ALL });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.finalUrl).toContain('/doc.pdf');
    expect(result.bytes.toString('utf-8')).toContain('%PDF-final');
  });
});

// ── httpsOnly / allowedPorts (t/2243): the caller's policy applies to the first URL and to every redirect hop ──────────────────────────────

describe('httpsOnly and allowedPorts policy (t/2243)', () => {
  const servers: http.Server[] = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map(stopServer)); });
  const start = async (handler: Handler) => { const s = await startServer(handler); servers.push(s.server); return s; };

  describe('refusedHop, the one check the loop runs on every hop', () => {
    const hop = (u: string, policy = {}) => refusedHop(new URL(u), policy);
    it('default policy: http and https on any port are allowed', () => {
      expect(hop('http://example.com/')).toBeUndefined();
      expect(hop('https://example.com:8443/')).toBeUndefined();
    });
    it('httpsOnly refuses http, allows https (the https-to-http redirect and the https-to-https redirect)', () => {
      expect(hop('http://example.com/', { httpsOnly: true })).toBe('protocol-not-allowed');
      expect(hop('https://example.com/', { httpsOnly: true })).toBeUndefined();
    });
    it('allowedPorts counts the scheme default port, and refuses any other', () => {
      expect(hop('https://example.com/', { allowedPorts: [443] })).toBeUndefined();
      expect(hop('https://example.com:443/', { allowedPorts: [443] })).toBeUndefined();
      expect(hop('https://example.com:8443/', { allowedPorts: [443] })).toBe('protocol-not-allowed');
      expect(hop('http://example.com/', { allowedPorts: [80] })).toBeUndefined();
      expect(hop('http://example.com/', { allowedPorts: [443] })).toBe('protocol-not-allowed');
    });
    it('an SSRF bracketed host is still ssrf-blocked, and a non-http scheme is still network, under any policy', () => {
      expect(hop('https://[::1]/', { httpsOnly: true })).toBe('ssrf-blocked');
      expect(hop('ftp://example.com/', { httpsOnly: true })).toBe('network');
    });
  });

  it.each([['text', fetchUrlForPrompt], ['binary', fetchUrlForPromptBinary]] as const)('%s: httpsOnly refuses an http first URL before any request is made', async (_n, fetcher) => {
    let hits = 0;
    const { url } = await start((_req, res) => { hits++; res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('x'); });
    const r = await fetcher(url, { checkAddress: ALLOW_ALL, httpsOnly: true });
    expect(r).toEqual({ ok: false, reason: 'protocol-not-allowed' });
    expect(hits).toBe(0);
  });

  it('without the options an http fetch works as before (default unchanged)', async () => {
    const { url } = await start((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('plain'); });
    const r = await fetchUrlForPrompt(url, { checkAddress: ALLOW_ALL });
    expect(r.ok).toBe(true);
  });

  it('allowedPorts refuses the first URL when its port is not listed, before any request', async () => {
    let hits = 0;
    const { url } = await start((_req, res) => { hits++; res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('x'); });
    expect(await fetchUrlForPrompt(url, { checkAddress: ALLOW_ALL, allowedPorts: [443] })).toEqual({ ok: false, reason: 'protocol-not-allowed' });
    expect(hits).toBe(0);
  });

  it('allowedPorts is applied to a REDIRECT hop: the first port is listed, the redirect target on another port is refused', async () => {
    let targetHits = 0;
    const target = await start((_req, res) => { targetHits++; res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('target'); });
    const first = await start((_req, res) => { res.writeHead(302, { Location: `${target.url}/x` }); res.end(); });
    const firstPort = Number(new URL(first.url).port);
    expect(await fetchUrlForPrompt(first.url, { checkAddress: ALLOW_ALL, allowedPorts: [firstPort, Number(new URL(target.url).port)] })).toMatchObject({ ok: true, text: expect.stringContaining('target') });
    targetHits = 0;
    expect(await fetchUrlForPrompt(first.url, { checkAddress: ALLOW_ALL, allowedPorts: [firstPort] })).toEqual({ ok: false, reason: 'protocol-not-allowed' });
    expect(targetHits).toBe(0);
  });
});
