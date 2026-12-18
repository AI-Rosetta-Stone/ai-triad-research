// @vitest-environment node
// t/2421: the readiness context comes from the topic's own manifest.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildTopicReadinessContext } from '../topicReadinessContext.js';
import { validateTopicDataRoot } from '../storage/dataRootValidator.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

describe('buildTopicReadinessContext (t/2421)', () => {
  const ctx = buildTopicReadinessContext(BUILTIN_AI_CONTEXT);
  const dir = BUILTIN_AI_CONTEXT.taxonomyDir;

  it('uses the manifest taxonomy directory and defaults derived to required', () => {
    expect(ctx.taxonomyDir).toBe(dir);
    expect(ctx.derived).toBe('required');
  });

  it('requires topic.json, every camp file and the situations file, in the manifest order', () => {
    const expected = [
      'topic.json',
      ...BUILTIN_AI_CONTEXT.camps.map((c) => `${dir}/${c.taxonomyFile}`),
      `${dir}/${BUILTIN_AI_CONTEXT.manifest.situations.file}`,
    ];
    expect([...ctx.requiredFiles]).toEqual(expected);
    expect(ctx.requiredFiles.length).toBe(BUILTIN_AI_CONTEXT.camps.length + 2);
  });

  it('passes the derived flag through, and never lists the optional situations fallback', () => {
    expect(buildTopicReadinessContext(BUILTIN_AI_CONTEXT, 'optional').derived).toBe('optional');
    const fb = BUILTIN_AI_CONTEXT.manifest.situations.fallbackFile;
    if (fb !== undefined) expect(ctx.requiredFiles.some((f) => f.endsWith(`/${fb}`))).toBe(false);
  });

  it('is accepted by validateTopicDataRoot: a pack with only its own files is ready when derived is optional, and refused when a named file is missing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-ctx-'));
    const saved = [process.env.DATA_ROOT_MOUNT_WAIT_MS, process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS]; // the refused arm must not wait out the real 180 s mount budget
    process.env.DATA_ROOT_MOUNT_WAIT_MS = '200'; process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS = '50';
    try {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      for (const f of ctx.requiredFiles) fs.writeFileSync(path.join(root, f), '{}\n');
      const topic = { id: 'fixture', dataRoot: root } as never;
      const optional = buildTopicReadinessContext(BUILTIN_AI_CONTEXT, 'optional');
      await expect(validateTopicDataRoot(topic, optional)).resolves.toBeUndefined();
      fs.rmSync(path.join(root, ctx.requiredFiles[1]));
      await expect(validateTopicDataRoot(topic, optional)).rejects.toThrow(new RegExp(BUILTIN_AI_CONTEXT.camps[0].taxonomyFile.replace('.', '\\.')));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (saved[0] === undefined) delete process.env.DATA_ROOT_MOUNT_WAIT_MS; else process.env.DATA_ROOT_MOUNT_WAIT_MS = saved[0];
      if (saved[1] === undefined) delete process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS; else process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS = saved[1];
    }
  }, 20000);
});
