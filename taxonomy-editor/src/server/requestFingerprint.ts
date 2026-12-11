// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1984 (t/1981): the client facts the request log line carries so DeployAzure can see which builds and bots keep the
// replica awake: the client build id, the referrer HOST only, and a salted hash of the user-agent with a coarse class.
// Data minimisation: the raw user-agent, the full referrer (path, query) and the client IP are never logged. The hash is a
// salted HMAC cut to 12 hex characters, so it groups requests from one client string without revealing it.

import crypto from 'crypto';
import type http from 'http';
import { log } from './logger.js';

export type UaClass = 'bot' | 'browser' | 'unknown';

const REFERRER_HOST_MAX = 100;
const BOT_RE = /bot|crawl|spider|slurp|scan|headless|monitor|uptime|preview|fetch|curl|wget|python|java\/|go-http|okhttp|axios|node-fetch|httpclient|libwww|postman/i;
const BROWSER_RE = /mozilla\/|chrome\/|safari\/|firefox\/|edg\//i;

/** The referrer's host alone: lowercase, [a-z0-9.-], at most 100 characters. No scheme, port, path or query. Null when there is none or it does not parse. */
export function referrerHost(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
  let host: string;
  try { host = new URL(raw).hostname.toLowerCase(); } catch { return null; /* telemetry — silent by design: a referrer that does not parse is simply not logged */ }
  if (!/^[a-z0-9.-]+$/.test(host) || host.length > REFERRER_HOST_MAX) return null;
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

/** 12 hex characters of an HMAC-SHA256 of the user-agent under the salt. Null when there is no user-agent. The raw string is never kept. */
export function uaHash(raw: unknown, salt: string = fingerprintSalt()): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  return crypto.createHmac('sha256', salt).update(raw.slice(0, 512)).digest('hex').slice(0, 12);
}

/** The fields the request-completion line adds: client_build (already sanitised, t/590), referrer_host, ua_hash, ua_class. Absent facts are omitted. */
export function requestClientFields(headers: http.IncomingHttpHeaders, clientBuild: string | undefined): Record<string, string> {
  const ua = headers['user-agent'];
  const fields: Record<string, string> = { ua_class: uaClass(ua) };
  if (clientBuild) fields.client_build = clientBuild;
  const host = referrerHost(headers['referer']);
  if (host) fields.referrer_host = host;
  const hash = uaHash(ua);
  if (hash) fields.ua_hash = hash;
  return fields;
}
