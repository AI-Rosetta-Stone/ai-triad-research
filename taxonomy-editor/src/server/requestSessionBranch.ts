// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3092: which session branch a request reads from. The session manager in server.ts is the DEFAULT topic's: its branch names exist only in that topic's repository. Carried
// into another topic's backend it makes every unpinned read a 404, which the readers take as an absent file. So another topic gets none; its own manager arrives with saving.

export async function requestSessionBranch(
  topicId: string,
  defaultTopicId: string,
  resolve: () => Promise<string | undefined>,
): Promise<string | undefined> {
  return topicId === defaultTopicId ? resolve() : undefined;
}
