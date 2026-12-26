// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3344: what a folder must pass before the app restarts onto it. No Electron import. A folder refused here is never opened, so
// the app cannot be left restarting onto one that fails its own start-up check (fileIO validateDataRoot).

import fs from 'fs';
import path from 'path';
import { createFsTopicReader } from '../../../lib/topic/reader.js';
import { packFolderState } from '../../../lib/topic/setupState.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { loadTopicAt } from './openTopic.js';
import { checkTopicFolder, linkedPackFolder, plainGitSetting, type PackGitCheck } from '../../../lib/topic/packGit.js';
import { plainGitHazard } from './topicGitHazard.js';

export type TopicFolderCheck =
  | { ok: true; id: string; name: string }
  | { ok: false; reason: string };

const refused = (reason: string): TopicFolderCheck => ({ ok: false, reason });
/** Text a topic's author wrote: no control or format characters reach the screen. */
export const shown = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').slice(0, 300);

const hasEntries = (dir: string): boolean => {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch { /* telemetry — silent by design: absent or not a folder is "nothing there", which the caller reports */ return false; }
};

const AGAIN = 'then open the topic again.';
const REMOVE = `Remove it, ${AGAIN}`;

/** The file or files a topic's git settings are read from (lib/topic/pack-git-policy.json), for the person to open (t/3462). */
function settingsFile(dir: string): string {
  const own = shown(path.join(dir, '.git', 'config'));
  const worktree = path.join(dir, '.git', 'config.worktree');
  return fs.existsSync(worktree) ? `${own} or ${shown(worktree)}` : own;
}

type Refused = Extract<PackGitCheck, { verdict: 'refuse' }>;

/** What the policy refused, in words: its reason codes are not for the screen. */
function refusal(dir: string, { reason, key, path: entry }: Refused): string {
  const where = shown(dir);
  const name = `'${shown(entry ?? '')}' in ${where}`;
  switch (reason) {
    case 'key':
    case 'value': return `The git setting '${shown(key ?? '')}' in ${settingsFile(dir)} is not allowed. ${REMOVE}`;
    case 'link': return `${name} is a link, and a topic may not hold that link. ${REMOVE}`;
    case 'forbidden_file': return `${name} is a file a topic may not hold. ${REMOVE}`;
    case 'attribute': return `${name} tells git to run a program. ${REMOVE}`;
    case 'git_not_directory': return `${name} is not a folder. ${REMOVE}`;
    case 'git_missing': return `There is no .git folder in ${where}. Restore it, ${AGAIN}`;
    case 'config_unreadable': return entry
      ? `Git cannot read ${name}. Check that the file can be opened, ${AGAIN}`
      : `Git cannot read its settings for ${where}. Check that git works in that folder, ${AGAIN}`;
    // Read from git's settings as a whole, so no one file can be named.
    default: return `The git setting '${shown(key ?? '')}', read in ${where}, is not allowed. Remove it from the git settings for that folder, ${AGAIN}`;
  }
}

/** git settings of the topic and of its sources repository. A folder with no git at all is fine, unless it is itself a bare repository. */
async function gitProblem(folder: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const sources = path.join(folder, 'sources');
  for (const dir of fs.existsSync(path.join(sources, '.git')) ? [folder, sources] : [folder]) {
    const check = await checkTopicFolder(dir, env);
    if (check.verdict === 'allow') {
      const setting = await plainGitSetting(dir, env);
      if (setting === null) continue;
      return `The git setting '${shown(setting)}' in ${settingsFile(dir)} is not allowed, because git would run it. ${REMOVE}`;
    }
    if (check.reason === 'git_missing' && !fs.existsSync(path.join(dir, 'HEAD'))) continue;
    return refusal(dir, check);
  }
  return null;
}

async function check(folder: string, env: NodeJS.ProcessEnv): Promise<TopicFolderCheck> {
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return refused('That folder is not there.');
  const linked = linkedPackFolder(folder);
  if (linked) return refused(`'${linked}' in that folder is a link to somewhere else, so the topic is not opened.`);

  const state = await packFolderState(createFsTopicReader(folder), (message) => console.warn(`WARN topicCheck: ${message}`));
  if (state.kind === 'broken') return refused(shown(state.reason));
  // A topic in setup has no manifest or taxonomy yet (t/3407). PowerShell treats it as a topic on its setup/flow.json.
  if (state.kind === 'in_setup') {
    const { topicId, name } = state.flow.pending ?? {};
    return checkedForGit(folder, env, topicId ?? '', name ?? path.basename(folder));
  }

  // Without topic.json PowerShell does not treat the folder as a topic and runs plain git in it (Security, t/3344#3). The AI
  // data stays reachable as the home entry, which is not checked here.
  if (state.kind === 'not_a_pack') return refused('That folder has no topic.json, so it is not a topic.');

  const loaded = await loadTopicAt(folder);
  if ('error' in loaded) return refused(shown(loaded.error.message));
  if (!('topic' in loaded)) return refused('That folder has no topic.json.');
  if (!hasEntries(path.join(folder, loaded.topic.taxonomyDir))) return refused(`That topic's folder '${shown(loaded.topic.taxonomyDir)}' is missing or empty.`);
  return checkedForGit(folder, env, loaded.topic.id, loaded.topic.name);
}

/** The last step for any topic: nothing in the folder that git would run. */
async function checkedForGit(folder: string, env: NodeJS.ProcessEnv, id: string, name: string): Promise<TopicFolderCheck> {
  const hazard = plainGitHazard(folder);
  if (hazard) return refused(shown(hazard));
  const git = await gitProblem(folder, env);
  return git ? refused(git) : { ok: true, id, name: shown(name) };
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
