// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Reads a pack's wording and intro files for the loader (t/2741; ruling t/2740#9 change 1). TOLERANT: every failure (the reader throws, the file is
 * absent, it is not JSON, a slot is malformed) leaves the affected slots or fields absent and is reported through `warn`; nothing here throws, and a
 * bad wording or intro file never makes a topic unready. Not browser code: it takes a TopicReader, which the hosted server backs with the GitHub API.
 */

import { readIntro } from './intro.js';
import type { TopicContent } from './context.js';
import type { TopicReader } from './reader.js';
import type { TopicManifest } from './schema.js';
import { readWording } from './wording.js';

export interface PackContent extends TopicContent {
  /** The raw texts that were read, for the loader's change token (a changed wording file refreshes the context). */
  readonly texts: readonly string[];
}

type Warn = (level: 'warn' | 'error', message: string) => void;

async function readJson(reader: TopicReader, topicId: string, packPath: string, what: string, ref: string, warn: Warn): Promise<{ text: string; json: unknown } | undefined> {
  const kind = what === 'wording file' ? 'wording' : 'intro';
  const tag = `PACK_CONTENT_UNREADABLE kind=${kind} topic=${topicId}`;
  let text: string | null;
  try { text = await reader.readText(packPath, { ref }); } catch (err) {
    warn('error', `${tag}: ${what} "${packPath}" could not be read (${(err instanceof Error ? err.message : String(err)).slice(0, 200)}); every ${what === 'wording file' ? 'slot' : 'field'} is absent`);
    return undefined;
  }
  if (text === null) { warn('warn', `${tag}: ${what} "${packPath}" is named by the manifest but absent; every ${what === 'wording file' ? 'slot' : 'field'} is absent`); return undefined; }
  try { return { text, json: JSON.parse(text) }; } catch (err) {
    warn('error', `${tag}: ${what} "${packPath}" is not valid JSON (${(err instanceof Error ? err.message : String(err)).slice(0, 120)}); every ${what === 'wording file' ? 'slot' : 'field'} is absent`);
    return undefined;
  }
}

export async function readPackContent(reader: TopicReader, manifest: TopicManifest, ref: string, warn: Warn): Promise<PackContent> {
  const facts = { campKeys: manifest.camps.map((c) => c.key), prefixes: manifest.camps.map((c) => c.prefix), variants: Object.fromEntries(manifest.camps.map((c) => [c.key, c.variants.map((v) => v.id)])) };
  const texts: string[] = [];
  let wording: TopicContent['wording'];
  let intro: TopicContent['intro'];
  const wordingPath = manifest.topic.framing.examples;
  if (wordingPath !== undefined) {
    const file = await readJson(reader, manifest.topic.id, wordingPath, 'wording file', ref, warn);
    if (file) {
      texts.push(file.text);
      const read = readWording(file.json, facts);
      for (const w of read.warnings) warn('warn', `wording file "${wordingPath}": ${w}`);
      wording = read.slots;
    }
  }
  const introPath = manifest.topic.intro;
  if (introPath !== undefined) {
    const file = await readJson(reader, manifest.topic.id, introPath, 'intro file', ref, warn);
    if (file) {
      texts.push(file.text);
      const read = readIntro(file.json, facts.campKeys);
      for (const w of read.warnings) warn('warn', `intro file "${introPath}": ${w}`);
      intro = read.fields;
    }
  }
  return { wording, intro, texts };
}
