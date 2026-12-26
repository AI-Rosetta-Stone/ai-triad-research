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

const taken = (folder: string): boolean => {
  const found = fs.statSync(folder, { throwIfNoEntry: false });
  return found !== undefined && !(found.isDirectory() && fs.readdirSync(folder).length === 0);
};

export function newTopicPlace(parent: string, name: string): { folder: string; problem: string | null } {
  const trimmed = name.trim();
  const leaf = folderName(trimmed);
  const folder = leaf ? path.join(parent, leaf) : parent;
  if (!trimmed) return { folder, problem: 'Give the topic a name.' };
  if (trimmed.length > NAME_MAX) return { folder, problem: `A topic name can be up to ${NAME_MAX} characters.` };
  if (NAME_REFUSED.test(trimmed) || !leaf) return { folder, problem: 'That name can\'t be used. Use letters, numbers and spaces.' };
  return { folder, problem: taken(folder) ? 'There is already a topic folder with that name.' : null };
}
