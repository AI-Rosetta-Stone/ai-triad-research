// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3190 (docs/ux/new-topic-flow.md 3.3): the folder a new topic's name makes, and why a name can't be used. No Electron import.

import fs from 'fs';
import path from 'path';

/** New-RSTopicPack's own limits on a name. */
const NAME_MAX = 80;
// The same characters New-RSTopicPack refuses.
const NAME_REFUSED = /[<>\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** The name as a folder name, or '' when nothing usable is left. */
export function folderName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  return DEVICE.test(cleaned) ? '' : cleaned;
}

/** The environment's names for the OneDrive folders: personal, and work or school. */
const ONEDRIVE = ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'];
const IN_ONEDRIVE = 'That folder is in OneDrive, and a topic can\'t be kept there. Choose another folder.';

/** Where the path really leads; the part that does not exist yet is kept as written. */
function realPath(target: string): string {
  const full = path.resolve(target);
  if (fs.existsSync(full)) return fs.realpathSync.native(full);
  const above = path.dirname(full);
  return above === full ? full : path.join(realPath(above), path.basename(full));
}

const within = (folder: string, root: string): boolean => {
  const to = path.relative(root, folder);
  return to !== '..' && !to.startsWith(`..${path.sep}`) && !path.isAbsolute(to);
};

/**
 * A topic does not work in a synced folder: OneDrive marks its folders as reparse points, which the topic commands refuse as
 * links, and it would upload other people's documents from sources/.
 */
function inOneDrive(folder: string, env: NodeJS.ProcessEnv): boolean {
  const real = realPath(folder);
  return ONEDRIVE.some((name) => Boolean(env[name]) && within(real, realPath(env[name] as string)));
}

const taken = (folder: string): boolean => {
  const found = fs.statSync(folder, { throwIfNoEntry: false });
  return found !== undefined && !(found.isDirectory() && fs.readdirSync(folder).length === 0);
};

export interface NewTopicPlace { folder: string; problem: string | null; /** The problem is where it would be kept, not the name. */ about?: 'place' }

export function newTopicPlace(parent: string, name: string, env: NodeJS.ProcessEnv = process.env): NewTopicPlace {
  const trimmed = name.trim();
  const leaf = folderName(trimmed);
  const folder = leaf ? path.join(parent, leaf) : parent;
  // Before the name: it is true whatever the name is.
  if (inOneDrive(folder, env)) return { folder, problem: IN_ONEDRIVE, about: 'place' };
  if (!trimmed) return { folder, problem: 'Give the topic a name.' };
  if (trimmed.length > NAME_MAX) return { folder, problem: `A topic name can be up to ${NAME_MAX} characters.` };
  if (NAME_REFUSED.test(trimmed) || !leaf) return { folder, problem: 'That name can\'t be used. Use letters, numbers and spaces.' };
  return { folder, problem: taken(folder) ? 'There is already a topic folder with that name.' : null };
}
