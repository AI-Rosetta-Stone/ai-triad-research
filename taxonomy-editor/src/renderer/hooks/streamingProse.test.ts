// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2484: a streaming chat reply shows only the decoded prose of the JSON envelope's `response`, whatever the chunk boundaries.
import { describe, it, expect } from 'vitest';
import { streamingProse } from './streamingProse';
import { parseChatResponse } from './useChatStore';

const BS = '\\';
const FULL = JSON.stringify({ response: 'Line one.\nShe said "hi" ' + BS + ' done é 😀 end', taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'high' }] });

/** What the reader sees after each prefix of the raw reply. */
const shown = (raw: string) => Array.from({ length: raw.length + 1 }, (_, i) => streamingProse(raw.slice(0, i)));

describe('streamingProse (t/2484)', () => {
  it('shows nothing before the response string starts, never braces or keys', () => {
    for (const s of ['', '{', '{ ', '{ "res', '{ "response"', '{ "response":', '{ "response": ']) expect(streamingProse(s), JSON.stringify(s)).toBe('');
  });

  it('shows the decoded prose so far, then exactly the final response once the string closes', () => {
    expect(streamingProse('{ "response": "To rigorously')).toBe('To rigorously');
    const r = parseChatResponse(FULL).response;
    expect(streamingProse(FULL)).toBe(r);
    expect(r).toContain('\n');
  });

  it('every split of the reply is a prefix of the final text: nothing wrong is ever shown', () => {
    const final = parseChatResponse(FULL).response;
    for (const [i, s] of shown(FULL).entries()) expect(final.startsWith(s), `prefix ${i}: ${JSON.stringify(s)}`).toBe(true);
  });

  it('stops at an unclosed escape and at a unicode escape cut short, and waits for the low half of a surrogate pair', () => {
    expect(streamingProse('{"response":"ab' + BS)).toBe('ab');
    expect(streamingProse('{"response":"ab' + BS + 'u00')).toBe('ab');
    expect(streamingProse('{"response":"ab' + BS + 'u00e9')).toBe('abé');
    expect(streamingProse('{"response":"ab' + BS + 'ud83d')).toBe('ab');
    expect(streamingProse('{"response":"ab' + BS + 'ud83d' + BS + 'ude')).toBe('ab');
    expect(streamingProse('{"response":"ab' + BS + 'ud83d' + BS + 'ude00')).toBe('ab😀');
    expect(streamingProse('{"response":"a' + BS + 'nb' + BS + '"c' + BS + BS + 'd')).toBe('a\nb"c' + BS + 'd');
  });

  it('a split inside the key shows nothing and the key can follow other fields', () => {
    expect(streamingProse('{"taxonomy_refs":[{"node_id":"x"}],"respo')).toBe('');
    expect(streamingProse('{"taxonomy_refs":[],"response":"Hi')).toBe('Hi');
  });

  it('never shows the fields after the response', () => {
    expect(streamingProse('{"response":"Done.","taxonomy_refs":[{"node_id":"acc-beliefs-001"')).toBe('Done.');
  });

  it('a plain-text reply (a model that ignored the envelope) is shown as it is', () => {
    expect(streamingProse('Plain answer, no JSON')).toBe('Plain answer, no JSON');
    expect(streamingProse('  Leading space')).toBe('Leading space');
  });

  it('a fenced envelope is read through the fence', () => {
    expect(streamingProse('```json\n{"response":"Hi there')).toBe('Hi there');
    expect(streamingProse('```json\n')).toBe('');
  });

  it('a thinking block shows nothing until it closes, then the answer', () => {
    expect(streamingProse('<think>let me think')).toBe('');
    expect(streamingProse('<think>done</think>{"response":"Ok')).toBe('Ok');
  });
});
