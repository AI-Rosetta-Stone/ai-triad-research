// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2787: the TypeScript twin of PowerShell's prompt renderer, held to it by one vector file (__fixtures__/prompt-render-cases.json) that both runtimes run.
// PowerShell owns the file (grammar v1, t/2744#4 and #6); this test runs every case and fails if a case is skipped.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { renderPromptTemplate, type RenderContext, type RenderRegistryEntry } from './promptRender.js';
import { BUILTIN_AI_DOMAIN_SHORT_NAME, builtinAiPromptWording } from './builtinAiWording.js';
import { BUILTIN_AI_CONTEXT } from './builtinContext.js';
import { renderRegistry } from './renderRegistry.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

interface Case { name: string; template: string; replacements?: Record<string, string>; expected?: string; errorCode?: string; warnings?: number; context?: Partial<RenderContext> }
const file = JSON.parse(readFileSync(path.join(HERE, '__fixtures__', 'prompt-render-cases.json'), 'utf8')) as {
  context: RenderContext; registry: Record<string, RenderRegistryEntry>; cases: Case[];
};

describe('prompt renderer vectors (shared with PowerShell)', () => {
  it('runs the whole file: at least the 32 cases PowerShell wrote, none without an expectation', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(32);
    for (const c of file.cases) expect(c.expected !== undefined || c.errorCode !== undefined, c.name).toBe(true);
  });
  it('is the file the Pester runner reads (once the PowerShell runner is in the tree)', () => {
    const pester = path.join(HERE, '..', '..', 'tests', 'RosettaStone.PromptRender.Tests.ps1');
    if (existsSync(pester)) expect(readFileSync(pester, 'utf8')).toContain('prompt-render-cases.json');
  });
  // A case's own `context` replaces the shared one key by key, as the Pester runner does (t/2826).
  for (const c of file.cases) {
    it(c.name, () => {
      const run = (): ReturnType<typeof renderPromptTemplate> => renderPromptTemplate(c.template, { context: { ...file.context, ...c.context }, registry: file.registry, replacements: c.replacements, promptName: 'vector' });
      if (c.errorCode) {
        let caught: unknown;
        try { run(); } catch (e) { caught = e; }
        expect(caught).toBeInstanceOf(ActionableError);
        expect((caught as ActionableError).code).toBe(c.errorCode);
        return;
      }
      const result = run();
      expect(result.text).toBe(c.expected);
      if (c.warnings !== undefined) expect(result.warnings).toHaveLength(c.warnings);
    });
  }
});

describe('U+E000 is reserved (t/2826)', () => {
  const marker = String.fromCharCode(0xE000);
  const code = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return (e as ActionableError).code; } return undefined; };
  it('a wording value or a context field that contains it is refused, with the shared code', () => {
    const base = file.context;
    expect(code(() => renderPromptTemplate('{{SLOT:note}}', { context: { ...base, wording: { ...base.wording, note: `a${marker}b` } }, registry: file.registry }))).toBe('template_reserved_character');
    expect(code(() => renderPromptTemplate('x', { context: { ...base, name: `N${marker}` } }))).toBe('template_reserved_character');
    expect(code(() => renderPromptTemplate('x', { context: { ...base, camps: [{ ...base.camps[0], description: marker }, ...base.camps.slice(1)] } }))).toBe('template_reserved_character');
  });
  it('input without it still renders', () => {
    expect(renderPromptTemplate('ok {{TOPIC_NAME}}', { context: file.context }).text).toBe('ok Clean Power');
  });
});

describe('renderer properties', () => {
  const ctx = file.context;
  it('does not rescan an inserted caller value', () => {
    expect(renderPromptTemplate('{{X}} {{TOPIC_NAME}}', { context: ctx, replacements: { X: '{{TOPIC_NAME}}' } }).text).toBe('{{TOPIC_NAME}} Clean Power');
  });
  it('is pure: the same input renders the same text twice', () => {
    const a = renderPromptTemplate('{{CAMP_LIST:bullet-label-key}}', { context: ctx });
    expect(renderPromptTemplate('{{CAMP_LIST:bullet-label-key}}', { context: ctx }).text).toBe(a.text);
  });
});

// t/3105: camp counts in words, the hyphenated domain phrase and `domainShortName`. PowerShell's half adds the same rows to the shared vector file.
describe('t/3105: count words, hyphenated domain, domain short name', () => {
  const camp = (key: string) => ({ key, label: key, prefix: key, description: `${key} camp` });
  const ctx = (n: number, wording?: RenderContext['wording']): RenderContext => ({ name: 'AI Policy', domainPhrase: 'AI policy', camps: ['one', 'two', 'three'].slice(0, n).map(camp), wording });
  const registry = renderRegistry();
  const render = (template: string, context: RenderContext): string => renderPromptTemplate(template, { context, registry }).text;

  it.each([
    ['{{CAMP_COUNT}}', '3', '2'],
    ['{{CAMP_COUNT:words}}', 'three', 'two'],
    ['{{CAMP_COUNT:all}}', 'all three', 'both'],
    ['{{CAMP_COUNT:words-with-situations}}', 'four', 'three'],
    ['{{TOPIC_DOMAIN:hyphenated}} views', 'AI-policy views', 'AI-policy views'],
    ['the {{SLOT:domainShortName}} debate', 'the AI policy debate', 'the AI policy debate'],
  ])('%s', (template, three, two) => {
    expect(render(template, ctx(3))).toBe(three);
    expect(render(template, ctx(2))).toBe(two);
  });

  it('a supplied domainShortName wins over the domain phrase', () => {
    expect(render('the {{SLOT:domainShortName}} debate', ctx(3, { domainShortName: 'AI' }))).toBe('the AI debate');
  });

  it('the built-in AI topic gets AI, a pack value beats it, and no other topic gets it', () => {
    const out = (id: string, wording: Record<string, unknown>) => render('{{SLOT:domainShortName}}', ctx(3, builtinAiPromptWording(id, wording)));
    expect(out(BUILTIN_AI_CONTEXT.id, {})).toBe(BUILTIN_AI_DOMAIN_SHORT_NAME);
    expect(out(BUILTIN_AI_CONTEXT.id, { domainShortName: 'machine' })).toBe('machine');
    expect(out('tidal-energy', {})).toBe('AI policy');
  });

  it.each(['{{CAMP_COUNT:word}}', '{{CAMP_COUNT:words:all}}', '{{TOPIC_DOMAIN:hyphen}}', '{{TOPIC_DOMAIN:hyphenated:x}}'])('%s is refused', (template) => {
    expect(() => render(template, ctx(3))).toThrowError(expect.objectContaining({ code: 'template_unknown_token' }) as Error);
  });
});

// t/3142: a topic with no campBlock gets one built from its own voice and guidance. PowerShell's half adds the same rows to the shared vector file.
describe('t/3142: derived camp blocks from the camp slots', () => {
  const camps = [{ key: 'solar', label: 'Solar', prefix: 'sol', description: 'Backs solar first.' }, { key: 'wind', label: 'Wind', prefix: 'win', description: 'Backs wind first.' }];
  const render = (prompt: string, wording?: RenderContext['wording']): string =>
    renderPromptTemplate(`{{SLOT:campBlock:${prompt}}}`, { context: { name: 'Power', domainPhrase: 'power', camps, wording }, registry: renderRegistry() }).text;
  const several = { solar: 'Bright.\nAlways on.', wind: 'Steady.' };

  it.each([
    ['pov-aphorism', 'campVoice', '  solar — Bright.\nAlways on.\n  wind — Steady.', '  solar — Backs solar first.\n  wind — Backs wind first.'],
    ['metadata-extraction', 'campClassificationGuidance', '  solar — Bright.\nAlways on.\n  wind — Steady.', '  solar — Backs solar first.\n  wind — Backs wind first.'],
    ['situation-candidates', 'campVoice', 'solar: Bright. Always on; wind: Steady', 'solar: Backs solar first; wind: Backs wind first'],
  ])('%s uses %s, and the description without it', (prompt, slot, supplied, derived) => {
    expect(render(prompt, { [slot]: several })).toBe(supplied);
    expect(render(prompt)).toBe(derived);
    expect(render(prompt, { [slot]: { solar: ' ' } })).toBe(derived);
  });

  it("a pack's own block wins", () => {
    expect(render('pov-aphorism', { campBlock: { 'pov-aphorism': 'its own' }, campVoice: several })).toBe('its own');
  });
});
