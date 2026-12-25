// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3344: what a folder must pass before the app restarts onto it. No Electron import. A folder refused here is never opened, so
// the app cannot be left restarting onto one that fails its own start-up check (fileIO validateDataRoot).

import fs from 'fs';
import path from 'path';
import { createFsTopicReader } from '../../../lib/topic/reader.js';
import { packFolderState } from '../../../lib/topic/setupState.js';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/browser.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { loadTopicAt } from './openTopic.js';
import { checkTopicFolder, linkedPackFolder } from './packGit.js';

export type TopicFolderCheck =
  | { ok: true; id: string; name: string; /** false: no topic.json, so the AI topic is used. */ manifest: boolean }
  | { ok: false; reason: string };

const refused = (reason: string): TopicFolderCheck => ({ ok: false, reason });
/** Text a topic's author wrote: no control or format characters reach the screen. */
const shown = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').slice(0, 300);

const hasEntries = (dir: string): boolean => {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch { /* telemetry — silent by design: absent or not a folder is "nothing there", which the caller reports */ return false; }
};

/** git settings of the topic and of its sources repository. A folder with no git at all is fine, unless it is itself a bare repository. */
async function gitProblem(folder: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const sources = path.join(folder, 'sources');
  for (const dir of fs.existsSync(path.join(sources, '.git')) ? [folder, sources] : [folder]) {
    const check = await checkTopicFolder(dir, env);
    if (check.verdict === 'allow') continue;
    if (check.reason === 'git_missing' && !fs.existsSync(path.join(dir, 'HEAD'))) continue;
    const what = check.key ? `the git setting '${check.key}'` : `'${check.path ?? check.reason}'`;
    return shown(`${what} in ${dir} is not allowed (${check.reason}). Remove it, then open the topic again.`);
  }
  return null;
}

async function check(folder: string, env: NodeJS.ProcessEnv): Promise<TopicFolderCheck> {
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return refused('That folder is not there.');
  const linked = linkedPackFolder(folder);
  if (linked) return refused(`'${linked}' in that folder is a link to somewhere else, so the topic is not opened.`);

  const state = await packFolderState(createFsTopicReader(folder), (message) => console.warn(`WARN topicCheck: ${message}`));
  if (state.kind === 'broken') return refused(shown(state.reason));
  if (state.kind === 'in_setup') return refused('That topic is still being set up, and the app cannot open it yet.');

  let answer: TopicFolderCheck;
  if (state.kind === 'not_a_pack') {
    if (!hasEntries(path.join(folder, 'taxonomy')) || !hasEntries(path.join(folder, 'dictionary'))) {
      return refused('That folder is not a topic: it has no topic.json, and no taxonomy and dictionary.');
    }
    answer = { ok: true, id: BUILTIN_AI_CONTEXT.id, name: BUILTIN_AI_CONTEXT.name, manifest: false };
  } else {
    const loaded = await loadTopicAt(folder);
    if ('error' in loaded) return refused(shown(loaded.error.message));
    if (!('topic' in loaded)) return refused('That folder has no topic.json.');
    if (!hasEntries(path.join(folder, loaded.topic.taxonomyDir))) return refused(`That topic's folder '${shown(loaded.topic.taxonomyDir)}' is missing or empty.`);
    answer = { ok: true, id: loaded.topic.id, name: loaded.topic.name, manifest: true };
  }
  const git = await gitProblem(folder, env);
  return git ? refused(git) : answer;
}

/** Never throws: a folder that cannot be read is refused with a plain reason. */
export async function inspectTopicFolder(folder: string, env: NodeJS.ProcessEnv = process.env): Promise<TopicFolderCheck> {
  try {
    return await check(path.resolve(folder), env);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicCheck', level: 'warn', message: `The folder ${folder} could not be checked`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return refused('That folder could not be read.');
  }
}
