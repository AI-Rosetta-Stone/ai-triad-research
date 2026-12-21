// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2421: a non-default topic is validated with a context built from ITS OWN loaded manifest. The registry and resolver are the real ones; the validate closure is the one server.ts passes.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { createTopicReadiness } from '../topicReadiness.js';
import { createTopicRegistry } from '../topicRegistry.js';
import { createTopicContextResolver } from '../topicContextResolver.js';
import { buildTopicReadinessContext } from '../topicReadinessContext.js';
import { validateTopicDataRoot } from '../storage/dataRootValidator.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AI_PACK = fs.readFileSync(path.join(here, '..', '..', '..', '..', 'lib', 'topic', '__fixtures__', 'ai-pack-topic.json'), 'utf8');

function energyPack(): { json: string; files: string[] } {
  const m = JSON.parse(AI_PACK) as { topic: Record<string, unknown>; camps: Record<string, unknown>[]; situations: { file: string } };
  m.topic = { ...m.topic, id: 'energy-policy', name: 'Energy policy' };
  const camp = (src: Record<string, unknown>, key: string, prefix: string): Record<string, unknown> => ({ ...src, key, prefix, label: key, shortLabel: prefix, taxonomyFile: `${key}.json`, persona: `personas/${key}.soul.json` });
  m.camps = [camp(m.camps[0], 'utilities', 'utl'), camp(m.camps[1], 'regulators', 'reg')];
  const dir = String(m.topic.taxonomyDir);
  return { json: JSON.stringify(m), files: [`${dir}/utilities.json`, `${dir}/regulators.json`, `${dir}/${m.situations.file}`] };
}

let root: string; let savedEnv: Array<string | undefined>;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-wiring-'));
  savedEnv = [process.env.DATA_ROOT_MOUNT_WAIT_MS, process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS];
  process.env.DATA_ROOT_MOUNT_WAIT_MS = '200'; process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS = '50';
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  if (savedEnv[0] === undefined) delete process.env.DATA_ROOT_MOUNT_WAIT_MS; else process.env.DATA_ROOT_MOUNT_WAIT_MS = savedEnv[0];
  if (savedEnv[1] === undefined) delete process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS; else process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS = savedEnv[1];
});

function wire(derived: 'required' | 'optional') {
  const list = JSON.stringify({ default: 'ai-policy', topics: [
    { id: 'ai-policy', dataRoot: 'D:/data-a', stateRoot: 'D:/state-a' },
    { id: 'energy-policy', dataRoot: root, stateRoot: path.join(root, 'state'), derived },
  ] });
  const registry = createTopicRegistry({ settingText: list, derived: () => { throw new Error('not derived'); }, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined });
  const resolver = createTopicContextResolver({
    registry, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, getDataRoot: () => 'D:/data-a',
    readFile: async (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } },
    fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: () => undefined, requestTopicId: () => 'ai-policy',
  });
  // The expression server.ts passes as `validate`.
  const readiness = createTopicReadiness({
    topics: registry.list.topics, defaultId: registry.defaultId, readDefault: () => ({ state: 'ready' }),
    validate: async (topic) => validateTopicDataRoot(topic, buildTopicReadinessContext(await resolver.forTopic(topic.id), topic.derived)),
  });
  return readiness;
}
const get = (r: ReturnType<typeof wire>) => r.snapshot().find((t) => t.topicId === 'energy-policy')!.readiness;

describe('the readiness validator is built from the topic\'s own manifest (t/2421)', () => {
  it('a non-AI pack with only its own manifest, camp files and situations file is READY when its entry says derived optional', async () => {
    const pack = energyPack();
    fs.writeFileSync(path.join(root, 'topic.json'), pack.json);
    for (const f of pack.files) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), '{}\n'); }
    const r = wire('optional');
    await r.ensure('energy-policy');
    expect(get(r).state).toBe('ready');
  }, 20000);

  it('a missing camp file of THAT pack fails readiness (not the AI pack\'s file names), with a code and no text', async () => {
    const pack = energyPack();
    fs.writeFileSync(path.join(root, 'topic.json'), pack.json);
    for (const f of pack.files.slice(1)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), '{}\n'); }
    const r = wire('optional');
    await r.ensure('energy-policy');
    expect(get(r).state).toBe('failed');
    expect(typeof get(r).reason).toBe('string');
  }, 20000);

  it('a pack with no readable manifest fails readiness (503 path); it is never ready on the built-in manifest', async () => {
    const r = wire('optional');
    await r.ensure('energy-policy');
    expect(get(r).state).toBe('failed');
  }, 20000);

  it('with derived required the derived files are demanded too (the AI pack\'s behaviour is unchanged)', async () => {
    const pack = energyPack();
    fs.writeFileSync(path.join(root, 'topic.json'), pack.json);
    for (const f of pack.files) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), '{}\n'); }
    const r = wire('required');
    await r.ensure('energy-policy');
    expect(get(r).state).toBe('failed'); // no dictionary, entities, organizations
  }, 20000);
});

describe('the wiring in server.ts (t/2421)', () => {
  it('passes validate to the registry, built from the topic\'s own manifest through the resolver', () => {
    const src = fs.readFileSync(path.resolve(here, '..', 'server.ts'), 'utf8');
    expect(src).toMatch(/createTopicReadiness\(\{[\s\S]{0,400}validate: async \(topic\) => validateTopicDataRoot\(topic, buildTopicReadinessContext\(await topicResolver\.forTopic\(topic\.id\), topic\.derived\)\)/);
    expect(src.indexOf('const topicResolver = createTopicContextResolver')).toBeLessThan(src.indexOf('const topicReadiness = createTopicReadiness'));
  });
});
