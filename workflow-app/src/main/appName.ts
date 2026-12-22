// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2197 (phase 3): the name the app DISPLAYS comes from the active topic's `topic.name`.
// The installer identity does not: `productName` in electron-builder.yml and the package description
// stay "AI Triad Workflow" on purpose, because Electron derives the user-data folder and the install
// identity from the product name, and changing it would strand the settings of the person who uses the
// app today (the same reason Azure resource names stay, D-127).

import type { TopicContext } from '../../../lib/topic/index.js';

/** Today's text, kept as the fallback so a topic without a usable name still shows the app's old name. */
export const FALLBACK_TOPIC_NAME = 'AI Triad';

/** The topic name to show. A blank or missing name falls back to today's text, with one WARN per call site. */
export function displayTopicName(topic: Pick<TopicContext, 'name'>, warn: (msg: string) => void = (m) => console.warn(m)): string {
  const name = typeof topic.name === 'string' ? topic.name.trim() : '';
  if (name) return name;
  warn(`WARN workflow-app: the topic has no name; showing "${FALLBACK_TOPIC_NAME}" (t/2197)`);
  return FALLBACK_TOPIC_NAME;
}

/** The displayed strings, built from one topic name. For the AI topic each is character for character what it was before. */
export function appNames(topic: Pick<TopicContext, 'name'>, warn?: (msg: string) => void): { appName: string; welcomeHeading: string; cannotStart: string } {
  const appName = `${displayTopicName(topic, warn)} Workflow`;
  return { appName, welcomeHeading: `${appName} Pipeline`, cannotStart: `${appName} cannot start` };
}
