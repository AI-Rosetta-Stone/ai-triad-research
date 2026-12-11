// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1984 (t/1981): the client facts the request log line carries so DeployAzure can see which builds and bots keep the
// replica awake: the client build id, the referrer HOST only, and a salted hash of the user-agent with a coarse class.
// Data minimisation (Security, p/93#361): the raw user-agent, the full referrer (path, query), an IP-literal or localhost referrer
// host and the client IP are never logged. The hash is a salted HMAC cut to 12 hex characters, and the salt is DERIVED PER UTC
// DAY from the configured secret: HMAC(LOG_FINGERPRINT_SALT, 'ua-hash:' + date). The same user-agent hashes the same all day,
// on every replica, and differently the next day, so the log line (which also carries the userId and requestId) never becomes a
// per-user device fingerprint across the log retention. ua_class is the cross-day signal. The salt is never logged.

import crypto from 'crypto';
import type http from 'http';
import { log } from './logger.js';

export type UaClass = 'bot' | 'browser' | 'unknown';

const REFERRER_HOST_MAX = 100;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const BOT_RE = /bot|crawl|spider|slurp|scan|headless|monitor|uptime|preview|fetch|curl|wget|python|java\/|go-http|okhttp|axios|node-fetch|httpclient|libwww|postman/i;
const BROWSER_RE = /mozilla\/|chrome\/|safari\/|firefox\/|edg\//i;

/** The referrer's host alone: lowercase, [a-z0-9.-], at most 100 characters. No scheme, port, path or query. Null when there is none, it does not parse, or it is an IP literal or localhost. */
export function referrerHost(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
  let host: string;
  try { host = new URL(raw).hostname.toLowerCase(); } catch { return null; /* telemetry — silent by design: a referrer that does not parse is simply not logged */ }
  if (!/^[a-z0-9.-]+$/.test(host) || host.length > REFERRER_HOST_MAX) return null;
  if (IPV4_RE.test(host) || host === 'localhost' || host.endsWith('.localhost')) return null; // an address names a client or an internal machine, not a site (IPv6 literals fail the charset above)
  return host;
}

/** A coarse class of the user-agent: a known automated client is a bot, a mainstream browser string is a browser, anything else (or none) is unknown. */
export function uaClass(raw: unknown): UaClass {
  if (typeof raw !== 'string' || raw.trim().length === 0) return 'unknown';
  if (BOT_RE.test(raw)) return 'bot';
  return BROWSER_RE.test(raw) ? 'browser' : 'unknown';
}

let processSalt: string | null = null;
let saltWarned = false;
function fingerprintSalt(): string {
  const configured = process.env.LOG_FINGERPRINT_SALT;
  if (configured && configured.length >= 8) return configured;
  if (!saltWarned) {
    saltWarned = true;
    log.server.warn({ component: 'request-fingerprint' }, 'LOG_FINGERPRINT_SALT is unset or shorter than 8 characters: using a per-process random salt, so the user-agent hash does not match across restarts (t/1984)');
  }
  processSalt ??= crypto.randomBytes(16).toString('hex');
  return processSalt;
}

/** The salt for one UTC day, derived from the secret so every replica agrees with no coordination: HMAC-SHA256(salt, 'ua-hash:' + YYYY-MM-DD). */
function daySalt(salt: string, now: Date): string {
  return crypto.createHmac('sha256', salt).update(`ua-hash:${now.toISOString().slice(0, 10)}`).digest('hex');
}

/** 12 hex characters of an HMAC-SHA256 of the user-agent under that UTC day's salt. Null when there is no user-agent. The raw string is never kept. */
export function uaHash(raw: unknown, salt: string = fingerprintSalt(), now: Date = new Date()): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  return crypto.createHmac('sha256', daySalt(salt, now)).update(raw.slice(0, 512)).digest('hex').slice(0, 12);
}

/** The fields the request-completion line adds: client_build (already sanitised, t/590), referrer_host, ua_hash, ua_class. Absent facts are omitted. */
export function requestClientFields(headers: http.IncomingHttpHeaders, clientBuild: string | undefined, now: Date = new Date()): Record<string, string> {
  const ua = headers['user-agent'];
  const fields: Record<string, string> = { ua_class: uaClass(ua) };
  if (clientBuild) fields.client_build = clientBuild;
  const host = referrerHost(headers['referer']);
  if (host) fields.referrer_host = host;
  const hash = uaHash(ua, undefined, now);
  if (hash) fields.ua_hash = hash;
  return fields;
}
