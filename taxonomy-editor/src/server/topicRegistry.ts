// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2159 (Phase 6 F1; design t/2159#3, format t/1951#5): the site's topic registry. It holds the list of topics ONE site hosts and where each
 * lives, and answers `forTopic(id)`. It is an OBJECT created once at boot (no module-level state, ADR-0004 rule 6) and it is the only server
 * code that interprets the `SITE_TOPICS` setting: server.ts reads the setting text ONCE at the edge and hands it in.
 *
 *  - A setting that is present is parsed by lib/topic's `parseSiteTopicList` (the one definition the template's test and CI also use). An
 *    invalid list throws that parser's ActionableError, so the start fails: the site cannot know its topics, and it does not guess.
 *  - No setting: the list is DERIVED from today's settings as ONE entry whose id is the built-in manifest's, with one WARN saying so.
 *    Production, staging, the desktop app and local runs need no setting change. The derivation exists only for the absent setting, which
 *    can only ever mean one topic: two topics exist only as a list with two entries.
 *  - `SITE_TOPICS_REQUIRED` (TL, p/16#1127): across DEPLOYS a site that serves two topics can lose the setting (a dropped env entry, a template
 *    regression, a rollback to an older template) and would then start quietly as AI-only. The flag is set in the same change that first adds a
 *    second topic; when it is true and `SITE_TOPICS` is absent, the start FAILS. Unset (today) it is inert. A value that is neither true nor
 *    false fails the start too, because a guard that silently reads as off guards nothing.
 *  - `forTopic(id)` of an id that is not in the list is a refusal, never the default topic. The message is fixed and does not echo the id
 *    (a raw request value must not reach a response or a log line through it).
 *
 * The built-in topic id is an ARGUMENT, supplied at the edge, so this file imports nothing of the AI pack.
 */

import path from 'path';
import { ActionableError } from '../../../lib/debate/errors.js';
import { parseSiteTopicList, parseSiteTopicListResult, siteTopicsById, type SiteTopic, type SiteTopicList } from '../../../lib/topic/siteTopics.js';

export const UNKNOWN_TOPIC_CODE = 'unknown_topic';
export const SITE_TOPICS_REQUIRED_CODE = 'site_topics_required';
export const SITE_TOPICS_REQUIRED_INVALID_CODE = 'site_topics_required_invalid';

/** Today's process-wide settings, read by server.ts at the edge, for the derived one-entry list. */
export interface DerivedTopicSettings {
  dataRoot: string;
  stateRoot: string;
  repo?: string | undefined;
  branch?: string | undefined;
  installationId?: string | undefined;
}

export interface TopicRegistryOptions {
  /** The `SITE_TOPICS` setting text, or undefined/blank when it is not set. */
  settingText: string | undefined;
  /** The `SITE_TOPICS_REQUIRED` setting text: true (`true` or `1`) makes an absent `SITE_TOPICS` fail the start; unset, blank, `false` and `0` leave it inert. */
  requiredText?: string | undefined;
  /** Today's settings, read only when there is no setting. */
  derived: () => DerivedTopicSettings;
  /** The id of the built-in manifest: the id of the derived entry. */
  builtinTopicId: string;
  warn: (message: string) => void;
}

export interface TopicRegistry {
  /** The id of the default topic: the one a request with no `/t/<id>/` prefix means. */
  readonly defaultId: string;
  /** True when the list was derived from today's settings rather than read from the setting. */
  readonly derived: boolean;
  readonly list: SiteTopicList;
  ids(): string[];
  has(id: string): boolean;
  /** The topic's settings, or an ActionableError (code `unknown_topic`) for an id not in the list. Never the default. */
  forTopic(id: string): SiteTopic;
}

/** One entry from today's settings. An optional field the list's own patterns refuse is dropped (with the WARN naming it), so a stray
 *  value in an environment variable cannot stop a one-topic site from starting. */
function derivedList(opts: TopicRegistryOptions): SiteTopicList {
  const s = opts.derived();
  const entry = {
    id: opts.builtinTopicId,
    dataRoot: path.resolve(s.dataRoot),
    stateRoot: path.resolve(s.stateRoot),
    ...(s.repo ? { repo: s.repo } : {}),
    ...(s.branch ? { branch: s.branch } : {}),
    ...(s.installationId ? { installationId: s.installationId } : {}),
    tools: 'all' as const, // t/2593: today's site offers every tool; the schema default [] (reading only) is for an entry written in the list
  };
  const candidate = { default: opts.builtinTopicId, topics: [entry] };
  if (parseSiteTopicListResult(candidate).ok) return parseSiteTopicList(candidate, 'the topic list derived from today\'s settings');
  const rootsOnly = { default: opts.builtinTopicId, topics: [{ id: entry.id, dataRoot: entry.dataRoot, stateRoot: entry.stateRoot, tools: 'all' as const }] };
  opts.warn('the repo, branch or installation id in today\'s settings does not fit the topic list\'s patterns; the derived entry carries the roots only');
  return parseSiteTopicList(rootsOnly, 'the topic list derived from today\'s settings');
}

/** The flag's text as a boolean; a value that is neither true nor false is refused (the start fails). */
function parseRequired(text: string | undefined): boolean {
  const v = (text ?? '').trim().toLowerCase();
  if (v === '' || v === 'false' || v === '0') return false;
  if (v === 'true' || v === '1') return true;
  throw new ActionableError({
    goal: 'Read the SITE_TOPICS_REQUIRED setting',
    problem: 'SITE_TOPICS_REQUIRED is neither true nor false',
    location: 'SITE_TOPICS_REQUIRED',
    nextSteps: ['Set SITE_TOPICS_REQUIRED to true or false in the deployment template, or remove it.'],
    code: SITE_TOPICS_REQUIRED_INVALID_CODE,
  });
}

export function createTopicRegistry(opts: TopicRegistryOptions): TopicRegistry {
  const required = parseRequired(opts.requiredText);
  const given = typeof opts.settingText === 'string' && opts.settingText.trim() !== '';
  if (required && !given) {
    throw new ActionableError({
      goal: 'Read the site topic list',
      problem: 'SITE_TOPICS_REQUIRED is set but SITE_TOPICS is absent: the site would start serving the built-in topic alone and every other topic would be missing',
      location: 'SITE_TOPICS',
      nextSteps: ['Restore the SITE_TOPICS setting in the deployment template (a dropped entry or an older template revision is the usual cause).', 'Or remove SITE_TOPICS_REQUIRED if the site is meant to serve one topic.'],
      code: SITE_TOPICS_REQUIRED_CODE,
    });
  }
  let list: SiteTopicList;
  if (given) list = parseSiteTopicList(opts.settingText, 'the SITE_TOPICS setting');
  else {
    list = derivedList(opts);
    opts.warn(`SITE_TOPICS is not set: the topic list is derived from today's settings as one topic, "${opts.builtinTopicId}"`);
  }
  const byId = siteTopicsById(list);
  return {
    defaultId: list.default,
    derived: !given,
    list,
    ids: () => [...byId.keys()],
    has: (id) => byId.has(id),
    forTopic(id) {
      const topic = byId.get(id);
      if (topic) return topic;
      throw new ActionableError({
        goal: 'Find the topic',
        problem: 'Unknown topic',
        location: 'topicRegistry.forTopic',
        nextSteps: ['Use a topic id from the site\'s topic list.'],
        code: UNKNOWN_TOPIC_CODE,
        httpStatus: 404,
      });
    },
  };
}
