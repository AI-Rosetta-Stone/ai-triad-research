// t/2787: loadPromptWithFragments renders the platform tokens for a topic and leaves the no-topic behaviour alone.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { guardedFs } from './__tests__/tempRootGuard.js';
import { clearPromptCache, loadPromptWithFragments } from './promptLoader.js';

const dirs: string[] = [];
function dir(files: Record<string, string>): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-'));
  dirs.push(d);
  const tfs = guardedFs(d);
  for (const [n, t] of Object.entries(files)) tfs.writeFileSync(path.join(d, n), t);
  return d;
}
afterEach(() => { clearPromptCache(); for (const d of dirs.splice(0)) guardedFs(d).rmSync(d, { recursive: true, force: true }); });

const context = { name: 'Clean Power', domainPhrase: 'clean power', camps: [{ key: 'solar', label: 'Solar', prefix: 'sol', description: 'd' }, { key: 'wind', label: 'Wind', prefix: 'win', description: 'd' }] };

describe('loadPromptWithFragments with a topic', () => {
  it('renders platform tokens, then expands fragments, and caches only the raw text', () => {
    const d = dir({ 'a.prompt': 'The {{TOPIC_DOMAIN}} debate: {{CAMP_KEYS:or}}. {{frag}}\n', 'frag.fragment.prompt': 'FRAG {{x}}\n' });
    expect(loadPromptWithFragments(d, 'a', { context })).toBe('The clean power debate: solar or wind. FRAG {{x}}' + String.fromCharCode(10));
    const other = { ...context, name: 'Other', domainPhrase: 'orchards' };
    expect(loadPromptWithFragments(d, 'a', { context: other })).toContain('The orchards debate');
  });
  it('without a topic nothing changes: platform tokens stay as text', () => {
    const d = dir({ 'a.prompt': 'The {{TOPIC_DOMAIN}} debate\n' });
    expect(loadPromptWithFragments(d, 'a')).toBe('The {{TOPIC_DOMAIN}} debate\n');
  });
  it('passes render warnings to onWarn', () => {
    const d = dir({ 'a.prompt': 'x{{SLOT:absent}}y\n' });
    const warns: string[] = [];
    expect(loadPromptWithFragments(d, 'a', { context, registry: { absent: { kind: 'text', ifAbsent: 'omit', promptInput: true } }, onWarn: (m) => warns.push(m) })).toBe('xy\n');
    expect(warns).toHaveLength(1);
  });
  it('a literal double brace from an escape or a wording value is not expanded as a fragment', () => {
    const d = dir({ 'a.prompt': 'esc \\{{frag}} / wording {{SLOT:note}} / real {{frag}}', 'frag.fragment.prompt': 'FRAGMENT' });
    const withNote = { ...context, wording: { note: 'see {{frag}}' } };
    expect(loadPromptWithFragments(d, 'a', { context: withNote, registry: { note: { kind: 'text', ifAbsent: 'omit', promptInput: true } } })).toBe('esc {{frag}} / wording see {{frag}} / real FRAGMENT');
  });
});
