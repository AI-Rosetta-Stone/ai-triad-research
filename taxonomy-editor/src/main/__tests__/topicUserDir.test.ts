import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { chooseServedTopic, resetServedTopic } from '../servedTopic.js';
import { topicUserDir } from '../topicUserDir.js';

const roots: string[] = [];
function rootWith(manifest?: unknown): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-user-dir-'));
  roots.push(root);
  if (manifest !== undefined) guardedFs(root).writeFileSync(path.join(root, 'topic.json'), JSON.stringify(manifest));
  return root;
}
const USER = path.join('user', 'data');

afterEach(() => {
  resetServedTopic();
  for (const root of roots.splice(0)) guardedFs(root).rmSync(root, { recursive: true, force: true });
});

describe('topicUserDir (t/3173)', () => {
  it('keeps the AI topic on the paths it has today', async () => {
    await chooseServedTopic(rootWith());
    expect(topicUserDir(USER, 'inquiry-results')).toBe(path.join(USER, 'inquiry-results'));
    expect(topicUserDir(USER, 'brief-exports')).toBe(path.join(USER, 'brief-exports'));
  });

  it('gives another topic its own folder under its id', async () => {
    const pack = { ...BUILTIN_AI_MANIFEST, topic: { ...BUILTIN_AI_MANIFEST.topic, id: 'energy-policy' } };
    expect((await chooseServedTopic(rootWith(pack))).kind).toBe('pack');
    expect(topicUserDir(USER, 'inquiry-results')).toBe(path.join(USER, 'topics', 'energy-policy', 'inquiry-results'));
    expect(topicUserDir(USER, 'brief-exports')).toBe(path.join(USER, 'topics', 'energy-policy', 'brief-exports'));
  });

  it('refuses when the manifest is unusable, instead of showing the AI topic\'s files', async () => {
    expect((await chooseServedTopic(rootWith({ packFormat: 1 }))).kind).toBe('refused');
    expect(() => topicUserDir(USER, 'inquiry-results')).toThrow();
  });
});
