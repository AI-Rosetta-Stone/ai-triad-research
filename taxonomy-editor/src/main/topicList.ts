// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3344: the topic folders opened on this computer, kept in the app's own user folder and never in a topic. No Electron import.

import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

const Entry = z.object({
  path: z.string().min(1),
  id: z.string(),
  name: z.string(),
  /** The folder the app opens when no topic is chosen (from .aitriad.json or the default). Choosing it clears the choice. */
  home: z.boolean().optional(),
});
const TopicList = z.object({ schemaVersion: z.literal(1), open: z.string().nullable(), topics: z.array(Entry) });

export type TopicEntry = z.infer<typeof Entry>;
export type TopicList = z.infer<typeof TopicList>;

export const topicListFile = (userData: string): string => path.join(userData, 'topics.json');
export const sameFolder = (a: string, b: string): boolean => path.relative(a, b) === '';

let chosen: string | null = null;
/** The folder this run was switched to (chosenTopic.ts), or null. */
export const markChosenFolder = (folder: string | null): void => { chosen = folder; };
/** True for a folder opened through the switcher: its git config is someone else's until checked. */
export const isChosenFolder = (folder: string): boolean => chosen !== null && sameFolder(chosen, folder);

const empty = (): TopicList => ({ schemaVersion: 1, open: null, topics: [] });

/** An unreadable list is an empty one, with a WARN: the app then opens its usual folder. */
export function readTopicList(file: string): TopicList {
  try {
    if (!fs.existsSync(file)) return empty();
    return TopicList.parse(JSON.parse(fs.readFileSync(file, 'utf-8')));
  } catch (err) {
    const message = `The list of topics opened on this computer (${file}) cannot be read, so it starts empty`;
    console.warn(`WARN topicList: ${message}`);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicList', level: 'warn', message,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return empty();
  }
}

export function writeTopicList(file: string, list: TopicList): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(list, null, 2) + '\n', 'utf-8');
  fs.renameSync(temp, file);
}

/** Adds or updates a folder's entry, the newest first. There is one home folder: the usual one can be changed. */
export function remember(list: TopicList, entry: TopicEntry): TopicList {
  const old = list.topics.find((t) => sameFolder(t.path, entry.path));
  const kept = list.topics.filter((t) => t !== old).map((t) => (entry.home ? { ...t, home: undefined } : t));
  return { ...list, topics: [{ ...entry, ...(old?.home || entry.home ? { home: true } : {}) }, ...kept] };
}

export function forget(list: TopicList, folder: string): TopicList {
  return { ...list, topics: list.topics.filter((t) => !sameFolder(t.path, folder)) };
}
