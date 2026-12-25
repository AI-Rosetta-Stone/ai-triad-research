// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2788: the prompts Summary Viewer loads are rendered for the topic before they go to a model.
// Done-when (t/2788#1): the three summary prompts for the AI topic are byte-equal to today's; a template that holds a token shows it
// rendered; a call whose template reads a required slot the pack lacks refuses. The registry must carry `promptInput` through (t/2787#21):
// mapped down to kind/ifAbsent alone, every `{{SLOT:...}}` token is refused as an unknown token.
// t/2974: the registry is the platform one-builder (lib/topic renderRegistry()), not a three-field copy — every slot field but usedBy
// reaches the renderer, so a field the platform adds (t/2744#11: neutralStyle, required, …) is never dropped here.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { clearPromptCache, loadPromptWithFragments } from '../../../lib/electron-shared/promptLoader.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { BUILTIN_AI_CONTEXT, WORDING_SLOTS } from '../../../lib/topic/index.js';
import { TEMPLATE_REQUIRED_SLOT_MISSING } from '../../../lib/topic/promptRender.js';
import { topicPromptRenderOptions } from './topicPromptOptions.js';

const dirs: string[] = [];
function tempDir(files: Record<string, string>): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-t2788-'));
  dirs.push(d);
  const tfs = guardedFs(d);
  for (const [n, t] of Object.entries(files)) tfs.writeFileSync(path.join(d, n), t);
  return d;
}
afterEach(() => {
  clearPromptCache();
  for (const d of dirs.splice(0)) guardedFs(d).rmSync(d, { recursive: true, force: true });
});

describe('topicPromptRenderOptions', () => {
  it('builds the registry with the platform one-builder: every slot field but usedBy reaches the renderer (t/2974)', () => {
    const { registry } = topicPromptRenderOptions(BUILTIN_AI_CONTEXT);
    expect(Object.keys(registry).sort()).toEqual([...WORDING_SLOTS.map((s) => s.id)].sort());
    for (const slot of WORDING_SLOTS) {
      const { id: _id, usedBy: _usedBy, ...definition } = slot;
      expect(registry[slot.id]).toEqual(definition);
    }
  });

  it('maps the AI topic name, domain phrase and camps', () => {
    const { context } = topicPromptRenderOptions(BUILTIN_AI_CONTEXT);
    expect(context.name).toBe('AI Triad');
    expect(context.domainPhrase).toBe('AI policy');
    expect(context.camps.map((c) => c.key)).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(context.camps.map((c) => c.prefix)).toEqual(['acc', 'saf', 'skp']);
    expect(context.camps.every((c) => c.description.length > 0)).toBe(true);
  });
});

describe('load-prompt renders for the topic', () => {
  it('renders the platform tokens of a template for the AI topic (done-when: a template holding a token shows it rendered)', () => {
    const d = tempDir({
      'tpl.prompt': 'Topic: {{TOPIC_NAME}}\nDomain: {{TOPIC_DOMAIN}}\nCamps: {{CAMP_KEYS:or}}\nCount: {{CAMP_COUNT}}\n{{frag}}\n',
      'frag.fragment.prompt': 'FRAG {{x}}\n',
    });
    expect(loadPromptWithFragments(d, 'tpl', topicPromptRenderOptions(BUILTIN_AI_CONTEXT))).toBe(
      'Topic: AI Triad\nDomain: AI policy\nCamps: accelerationist or safetyist or skeptic\nCount: 3\nFRAG {{x}}\n',
    );
    // Without a topic the platform tokens stay as text: rendering is what t/2788 changed, and fragments expand either way.
    expect(loadPromptWithFragments(d, 'tpl')).toBe('Topic: {{TOPIC_NAME}}\nDomain: {{TOPIC_DOMAIN}}\nCamps: {{CAMP_KEYS:or}}\nCount: {{CAMP_COUNT}}\nFRAG {{x}}\n');
  });

  it('renders an absent prompt-input slot empty and warns once per distinct token (t/2744#9)', () => {
    const d = tempDir({ 'tpl.prompt': 'x{{SLOT:campVoice}}y\n' });
    const warns: string[] = [];
    const rendered = loadPromptWithFragments(d, 'tpl', { ...topicPromptRenderOptions(BUILTIN_AI_CONTEXT), onWarn: (m) => warns.push(m) });
    expect(rendered).toBe('xy\n');
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('{{SLOT:campVoice}}');
  });

  it('refuses a call whose template reads a required slot the pack lacks (done-when: a missing required slot refuses the call)', () => {
    const d = tempDir({ 'tpl.prompt': 'x{{SLOT:campVoice}}y\n' });
    const options = topicPromptRenderOptions(BUILTIN_AI_CONTEXT);
    options.registry.campVoice = { ...options.registry.campVoice, required: true };
    let error: unknown;
    try {
      loadPromptWithFragments(d, 'tpl', options);
    } catch (e) { /* telemetry — silent by design: the test captures the refusal to assert on it */
      error = e;
    }
    expect(error).toBeInstanceOf(ActionableError);
    expect((error as ActionableError).code).toBe(TEMPLATE_REQUIRED_SLOT_MISSING);
  });
});

describe('the three summary prompts (done-when: byte-equal to today for the AI topic)', () => {
  // The app's prompts directory: vitest runs from the package folder (summary-viewer), so the repo root is one level up.
  const PROMPTS_DIR = path.resolve(process.cwd(), '..', 'scripts', 'AITriad', 'Prompts');
  const SUMMARY_PROMPTS = ['hierarchy-placement-single', 'attribute-extraction-single', 'edge-discovery-single'] as const;

  it('load for the AI topic byte-equal to the no-topic form, with no platform token left unrendered', () => {
    for (const name of SUMMARY_PROMPTS) {
      const today = loadPromptWithFragments(PROMPTS_DIR, name);
      const rendered = loadPromptWithFragments(PROMPTS_DIR, name, topicPromptRenderOptions(BUILTIN_AI_CONTEXT));
      // Byte-equal to today's bytes (t/2788#1). If a later ticket adds a platform token to one of these files, this test fails by
      // design: update it consciously when the system prompt the app sends a model is meant to change.
      // t/3315: the files carry the two platform tokens; for the AI topic they render as the words they replaced.
      expect(rendered).toBe(today.replaceAll('{{TOPIC_NAME}}', 'AI Triad').replaceAll('{{TOPIC_DOMAIN}}', 'AI policy'));
      expect(rendered).not.toContain('\uE000');
      for (const token of ['{{TOPIC_', '{{CAMP_', '{{SLOT:']) expect(rendered).not.toContain(token);
    }
  });
});