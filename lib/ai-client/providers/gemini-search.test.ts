// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { ActionableError } from '../../debate/errors.js';
import type { FetchFn } from '../types.js';
import { geminiGroundedSearch, GROUNDED_SEARCH_ERROR_BODY_MAX } from './gemini-search.js';

const failing = (status: number, body: string): FetchFn =>
  (async () => new Response(body, { status })) as unknown as FetchFn;

async function problemOf(body: string): Promise<string> {
  try {
    await geminiGroundedSearch(failing(429, body), 'q', 'gemini-test', 'key');
  } catch (e) {
    expect(e).toBeInstanceOf(ActionableError);
    return (e as ActionableError).problem;
  }
  throw new Error('expected geminiGroundedSearch to throw');
}

describe('geminiGroundedSearch error body (t/1169)', () => {
  it('keeps the quota metric name that sits past 300 characters of a 429 body', async () => {
    const metric = 'generativelanguage.googleapis.com/generate_content_free_tier_requests';
    const body = JSON.stringify({ error: { code: 429, message: `${'x'.repeat(450)} quotaMetric: ${metric}` } });
    expect(body.indexOf(metric)).toBeGreaterThan(300);
    expect(await problemOf(body)).toContain(metric);
  });

  it('still bounds a very long body', async () => {
    const problem = await problemOf('y'.repeat(GROUNDED_SEARCH_ERROR_BODY_MAX * 3));
    expect(problem).toBe(`API error 429: ${'y'.repeat(GROUNDED_SEARCH_ERROR_BODY_MAX)}`);
  });
});

describe('geminiGroundedSearch queries (t/3415)', () => {
  const answering = (groundingMetadata: object): FetchFn =>
    (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'a' }] }, groundingMetadata }] }), { status: 200 })) as unknown as FetchFn;
  const groundingChunks = [{ web: { uri: 'https://example.org/toll', title: 'example.org' } }];

  it('reports the queries Gemini ran, and keeps source titles on the citations', async () => {
    const r = await geminiGroundedSearch(answering({ webSearchQueries: ['new york toll 2026', ''], groundingChunks }), 'q', 'gemini-test', 'key');
    expect(r.searchQueries).toEqual(['new york toll 2026']);
    expect(r.citations?.map(c => c.title)).toEqual(['example.org']);
  });

  it('reports no queries, never titles, when Gemini lists none', async () => {
    const r = await geminiGroundedSearch(answering({ groundingChunks }), 'q', 'gemini-test', 'key');
    expect(r.searchQueries).toBeUndefined();
    expect(r.citations).toHaveLength(1);
  });
});
