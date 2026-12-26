// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3475: what the step 4 and 5 screens show: the drafted ideas, each camp's voice and the voice-check debate. Read only,
// through the pack's safe path; the page names no file. No Electron import.

import { z } from 'zod';
import { listPackDirSync, readPackFileSync } from '../../../../lib/topic/packFiles.js';
import { parseTopicManifestResult } from '../../../../lib/topic/parse.js';
import { dropUnknownCompatRecords } from '../../../../lib/topic/compatRead.js';
import { TOPIC_MANIFEST_FILE } from '../../../../lib/topic/loader.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type { TopicSeedProposal, TopicSeedsRead, TopicTestDebateRead, TopicVoicesRead } from '../../shared/topicSetupContract.js';
import { redactValue } from './psProcess.js';

const SEED_FILE = /^seed-[0-9-]+\.json$/;
const TEST_DEBATE_FILE = /^persona-test-[0-9-]+-debate\.json$/;

const idea = z.looseObject({
  pov: z.string(), category: z.string().optional(), suggested_id: z.string(), label: z.string(), description: z.string().default(''),
  rationale: z.string().optional(), status: z.string().optional(),
});
const seedFile = z.looseObject({ generated_at: z.string().optional(), proposals: z.array(idea).max(2_000) });
const voiceFile = z.record(z.string(), z.unknown());
const debateFile = z.looseObject({
  transcript: z.array(z.looseObject({ speaker: z.string(), type: z.string(), content: z.string() })).max(2_000),
});

type Invalid = { state: 'invalid'; problem: string };
type Read<T> = { state: 'ok'; value: T } | { state: 'absent' } | Invalid;

function unreadable(what: string, err: unknown): Invalid {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'topicSetup', level: 'warn', message: `the ${what} could not be read`,
    error: { name: (err as Error).name ?? 'Error', message: String(err) },
  });
  return { state: 'invalid', problem: `The topic's ${what} could not be read.` };
}

function readJson<S extends z.ZodType>(folder: string, file: string, schema: S, what: string): Read<z.output<S>> {
  try {
    const bytes = readPackFileSync(folder, file);
    if (!bytes) return { state: 'absent' };
    const read = schema.safeParse(JSON.parse(bytes.toString('utf8')));
    if (read.success) return { state: 'ok', value: redactValue(read.data, []) as z.output<S> };
    return { state: 'invalid', problem: `The topic's ${what} is not in the expected form.` };
  } catch (err) {
    /* telemetry — silent by design: unreadable() records it */
    return unreadable(what, err);
  }
}

/** The names in one of the topic's folders that match, oldest first (they carry their time). */
function names(folder: string, dir: string, match: RegExp, what: string): Read<string[]> {
  try {
    const found = (listPackDirSync(folder, dir) ?? []).filter((name) => match.test(name)).sort();
    return found.length ? { state: 'ok', value: found } : { state: 'absent' };
  } catch (err) {
    /* telemetry — silent by design: unreadable() records it */
    return unreadable(what, err);
  }
}

function manifest(folder: string) {
  const file = readJson(folder, TOPIC_MANIFEST_FILE, z.unknown(), 'topic file');
  if (file.state !== 'ok') return file;
  const parsed = parseTopicManifestResult(dropUnknownCompatRecords(file.value).raw);
  return parsed.ok ? { state: 'ok' as const, value: parsed.manifest } : { state: 'invalid' as const, problem: 'The topic\'s topic file is not in the expected form.' };
}

export function createSetupReads(pack: () => string | null) {
  return {
    /** The pack-relative path of one seed file that is there, or null. */
    seedPath(name: string): string | null {
      const folder = pack();
      const topic = folder ? manifest(folder) : null;
      if (!folder || topic?.state !== 'ok') return null;
      const dir = `${topic.value.topic.taxonomyDir ?? 'taxonomy'}/proposals`;
      const found = names(folder, dir, SEED_FILE, 'drafted ideas');
      return found.state === 'ok' && found.value.includes(name) ? `${dir}/${name}` : null;
    },

    async readSeeds(): Promise<TopicSeedsRead> {
      const folder = pack();
      if (!folder) return { state: 'absent' };
      const topic = manifest(folder);
      if (topic.state !== 'ok') return topic;
      const dir = `${topic.value.topic.taxonomyDir ?? 'taxonomy'}/proposals`;
      const found = names(folder, dir, SEED_FILE, 'drafted ideas');
      if (found.state !== 'ok') return found;
      const files: Extract<TopicSeedsRead, { state: 'ok' }>['files'] = [];
      for (const file of found.value) {
        const read = readJson(folder, `${dir}/${file}`, seedFile, 'drafted ideas');
        if (read.state === 'invalid') return read;
        if (read.state === 'absent') continue;
        const proposals = read.value.proposals.map((p, index) => ({ ...p, index }) as TopicSeedProposal);
        files.push({ file, generatedAt: read.value.generated_at, proposals });
      }
      return { state: 'ok', files };
    },

    async readVoices(): Promise<TopicVoicesRead> {
      const folder = pack();
      if (!folder) return { state: 'absent' };
      const topic = manifest(folder);
      if (topic.state !== 'ok') return topic;
      const voices: Extract<TopicVoicesRead, { state: 'ok' }>['voices'] = [];
      for (const camp of topic.value.camps) {
        const read = readJson(folder, camp.persona ?? `personas/${camp.key}.soul.json`, voiceFile, `${camp.key} voice`);
        // The person knows the camp by its name; the log line above keeps the key.
        if (read.state === 'invalid') return { state: 'invalid', problem: `The voice for ${camp.label} could not be read.` };
        voices.push({ camp: camp.key, persona: read.state === 'ok' ? read.value : null });
      }
      return { state: 'ok', voices };
    },

    async readTestDebate(): Promise<TopicTestDebateRead> {
      const folder = pack();
      if (!folder) return { state: 'absent' };
      const found = names(folder, 'debates', TEST_DEBATE_FILE, 'voice check');
      if (found.state !== 'ok') return found;
      const file = found.value[found.value.length - 1];
      const read = readJson(folder, `debates/${file}`, debateFile, 'voice check');
      if (read.state !== 'ok') return read;
      return { state: 'ok', file, transcript: read.value.transcript.map(({ speaker, type, content }) => ({ speaker, type, content })) };
    },
  };
}
