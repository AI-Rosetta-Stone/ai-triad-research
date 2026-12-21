// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S4 test helper: a topic context that is NOT the AI pack (two camps, 'utilities' and 'regulators', prefixes utl and reg),
// so a test shows a route reads the camps from the context and not from a literal.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createTopicContext, type TopicContext } from '../../../../lib/topic/context.js';
import { parseTopicManifest } from '../../../../lib/topic/parse.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AI_PACK = fs.readFileSync(path.join(here, '..', '..', '..', '..', 'lib', 'topic', '__fixtures__', 'ai-pack-topic.json'), 'utf8');

/** `opts.id` renames the topic; `opts.stemSuffix` makes the taxonomy file stem differ from the camp key (so a test can tell `fileStem` from `key`). */
export function nonAiTopicContext(opts: { id?: string; stemSuffix?: string } = {}): TopicContext {
  const m = JSON.parse(AI_PACK) as { topic: Record<string, unknown>; camps: Record<string, unknown>[] };
  m.topic = { ...m.topic, id: opts.id ?? 'energy-policy', name: 'Energy policy' };
  const camp = (src: Record<string, unknown>, key: string, prefix: string, label: string): Record<string, unknown> => ({
    ...src, key, prefix, label, shortLabel: prefix, taxonomyFile: `${key}${opts.stemSuffix ?? ''}.json`, persona: `personas/${key}.soul.json`,
  });
  m.camps = [camp(m.camps[0], 'utilities', 'utl', 'Utilities'), camp(m.camps[1], 'regulators', 'reg', 'Regulators')];
  return createTopicContext(parseTopicManifest(m, 'nonAiTopicContext test helper'), { packRoot: 'D:/topics/energy' });
}
