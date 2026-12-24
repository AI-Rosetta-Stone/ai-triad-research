// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * What a folder is: a pack in setup, an ordinary pack, a broken one, or not a pack (t/3148#3, #4 change 7), and the flow's
 * thresholds. Reads through a TopicReader, so every file passes the pack containment checks.
 */

import { parseTopicManifestResult } from './parse.js';
import { dropUnknownCompatRecords } from './compatRead.js';
import { TOPIC_MANIFEST_FILE } from './loader.js';
import type { TopicReader } from './reader.js';
import { SETUP_FILES, SetupFlowSchema, SetupThresholdsSchema, type SetupFlow } from './setupSchema.js';
import DEFAULTS from './setup-thresholds.defaults.json' with { type: 'json' };

export type PackFolderState =
  /** A valid flow file and no topic.json yet. */
  | { kind: 'in_setup'; flow: SetupFlow }
  /** A valid manifest. `flow` is present when the pack has readable setup progress. */
  | { kind: 'pack'; flow?: SetupFlow }
  | { kind: 'broken'; reason: string }
  | { kind: 'not_a_pack' };

export type SetupWarn = (message: string) => void;

type FileRead = { kind: 'absent' } | { kind: 'ok'; value: unknown } | { kind: 'bad'; reason: string };

async function readJson(reader: TopicReader, file: string): Promise<FileRead> {
  const text = await reader.readText(file);
  if (text === null) return { kind: 'absent' };
  try {
    return { kind: 'ok', value: JSON.parse(text) };
  } catch (err) {
    return { kind: 'bad', reason: `${file} is not valid JSON (${(err as Error).message.slice(0, 200)})` };
  }
}

type FlowRead = { kind: 'absent' } | { kind: 'ok'; flow: SetupFlow } | { kind: 'bad'; reason: string };

async function readFlow(reader: TopicReader): Promise<FlowRead> {
  const read = await readJson(reader, SETUP_FILES.flow);
  if (read.kind !== 'ok') return read;
  const parsed = SetupFlowSchema.safeParse(read.value);
  if (parsed.success) return { kind: 'ok', flow: parsed.data };
  const first = parsed.error.issues[0];
  return { kind: 'bad', reason: `${SETUP_FILES.flow}: ${first.path.join('.')}: ${first.message}` };
}

/** Which of the states a pack folder is in. A bad progress file never locks a person out of a finished topic. */
export async function packFolderState(reader: TopicReader, warn: SetupWarn): Promise<PackFolderState> {
  const manifest = await readJson(reader, TOPIC_MANIFEST_FILE);
  const flow = await readFlow(reader);
  if (manifest.kind === 'absent') {
    if (flow.kind === 'absent') return { kind: 'not_a_pack' };
    if (flow.kind === 'bad') return { kind: 'broken', reason: flow.reason };
    // Stage 3 writes topic.json before it marks itself approved, so an approved stage 3 without one is damage.
    if (flow.flow.stages['3']?.state === 'approved') return { kind: 'broken', reason: `stage 3 is approved but ${TOPIC_MANIFEST_FILE} is absent` };
    return { kind: 'in_setup', flow: flow.flow };
  }
  if (manifest.kind === 'bad') return { kind: 'broken', reason: manifest.reason };
  const parsed = parseTopicManifestResult(dropUnknownCompatRecords(manifest.value).raw);
  if (!parsed.ok) return { kind: 'broken', reason: `${TOPIC_MANIFEST_FILE}: ${parsed.issues[0].path}: ${parsed.issues[0].message}` };
  if (flow.kind === 'bad') {
    warn(`the setup progress of topic "${parsed.manifest.topic.id}" cannot be read, so it is not shown: ${flow.reason}`);
    return { kind: 'pack' };
  }
  return flow.kind === 'ok' ? { kind: 'pack', flow: flow.flow } : { kind: 'pack' };
}

const defaultThresholds = (): Record<string, number> =>
  Object.fromEntries(Object.entries(DEFAULTS as Record<string, number>).filter(([k]) => k !== 'schemaVersion'));

/**
 * The pack's thresholds over the template defaults. A name the defaults do not have is kept out and warned, so a typing mistake
 * is visible; an unreadable file is warned and the defaults are used.
 */
export async function readSetupThresholds(reader: TopicReader, warn: SetupWarn, defaults: Record<string, number> = defaultThresholds()): Promise<Record<string, number>> {
  const read = await readJson(reader, SETUP_FILES.thresholds);
  if (read.kind === 'absent') return { ...defaults };
  const parsed = read.kind === 'ok' ? SetupThresholdsSchema.safeParse(read.value) : undefined;
  if (!parsed?.success) {
    warn(`${SETUP_FILES.thresholds} cannot be read, so the default thresholds are used`);
    return { ...defaults };
  }
  const out = { ...defaults };
  for (const [name, value] of Object.entries(parsed.data as Record<string, number>)) {
    if (name === 'schemaVersion') continue;
    if (Object.hasOwn(defaults, name)) out[name] = value;
    else warn(`${SETUP_FILES.thresholds} names "${name.slice(0, 60)}", which is not a threshold; it is ignored`);
  }
  return out;
}
