// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/677 item 5 (t/574 §3): every 'per-visitor' route in anonGetAllowlist.ts reads the caller's OWN data, keyed on
// getStorageUserId() (anon-<uuid> for an anonymous visitor), never getCurrentUserId() (the principal, which is the
// shared '_local' for every anonymous visitor). Static guard: each per-visitor route's GET handler body, and the
// stores those handlers read through (STORES below), contain no getCurrentUserId(). A new per-visitor route is checked
// automatically (its handler must exist and be clean); if it reads through a new store, add that store to STORES.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ANON_GET_ROUTES } from '../security/anonGetAllowlist.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = path.resolve(here, '..');

/** The store files the per-visitor handlers read through (resolved by reading the handlers, t/677#4 audit). */
const STORES = ['storage/debateStore.ts', 'storage/opedStore.ts', 'storage/opedRunStore.ts', 'routes/preferences.ts'];

function handlerBody(route: string): { file: string; body: string } | null {
  for (const f of fs.readdirSync(path.join(server, 'routes')).filter(n => n.endsWith('.ts'))) {
    const s = fs.readFileSync(path.join(server, 'routes', f), 'utf-8');
    const i = s.indexOf(`get('${route}'`);
    if (i < 0) continue;
    const rest = s.slice(i + 5);
    const j = rest.search(/\n {2}(get|post|put|patch|del)\('/);
    return { file: f, body: rest.slice(0, j < 0 ? rest.length : j) };
  }
  return null;
}

const perVisitor = Object.entries(ANON_GET_ROUTES as Record<string, { class: string }>)
  .filter(([, v]) => v.class === 'per-visitor').map(([k]) => k);

describe('t/677 item 5: per-visitor routes key on getStorageUserId, never getCurrentUserId', () => {
  it('the allowlist still has per-visitor routes to check', () => {
    expect(perVisitor.length).toBeGreaterThanOrEqual(13);
  });

  it.each(perVisitor)('%s: its GET handler exists and never calls getCurrentUserId()', (route) => {
    const h = handlerBody(route);
    expect(h, `no get('${route}') handler found under routes/`).not.toBeNull();
    expect(h!.body).not.toMatch(/\bgetCurrentUserId\s*\(/);
  });

  it.each(STORES)('%s keys per-visitor data on getStorageUserId(), never getCurrentUserId()', (rel) => {
    const s = fs.readFileSync(path.join(server, rel), 'utf-8');
    expect(s).toMatch(/\bgetStorageUserId\s*\(/);
    expect(s).not.toMatch(/\bgetCurrentUserId\s*\(/);
  });
});
