// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2161 (Phase 6, PR1): the ONE list of blob kinds a non-default topic owns, with the access class of each. No imports, so DeployAzure's lifecycle-rule test can
 * import it and diff its names AND classes against `topicBlobKinds` in main.bicep, both ways (t/2161#17).
 *
 * A blob name is `<kind>/<topicId>/...`, so a lifecycle rule selects `<kind>/` and one rule per kind covers every topic. Every class of blob with its own age, version
 * retention or access is its own kind (t/2161#11). The CLASS decides the container, never a path: private kinds live in `topics` (`staging-topics`), the one
 * published kind in `topics-published` (`staging-topics-published`), so a grant on one container can never reach the other's kinds (TL p/50#417, Security t/2161#15).
 * `published` names a retention/audit class, NOT a public-read class: even community items carry a server-only owner key, so no kind is ever handed out as a raw blob.
 *
 * An explicit table: a kind with no class cannot exist (the type forces one), there is no default-published path, and a test pins that exactly ONE kind is published.
 * Adding a kind is one line here and one in main.bicep.
 */

export type TopicBlobClass = 'private' | 'published';

export const TOPIC_BLOB_KIND_CLASS = {
  users: 'private',
  preferences: 'private',
  'support-cases': 'private',
  'community-moderation': 'private',
  'community-drafts': 'private',
  'community-glossary': 'private',
  'anon-oped': 'private',
  'brief-exports': 'private',
  'glossary-draft': 'private',
  state: 'private',
  admin: 'private',
  'community-published': 'published',
} as const satisfies Record<string, TopicBlobClass>;

export type TopicBlobKind = keyof typeof TOPIC_BLOB_KIND_CLASS;

/** Every kind, in table order. */
export const TOPIC_BLOB_KINDS = Object.freeze(Object.keys(TOPIC_BLOB_KIND_CLASS) as TopicBlobKind[]);

export function isTopicBlobKind(kind: unknown): kind is TopicBlobKind {
  return typeof kind === 'string' && Object.prototype.hasOwnProperty.call(TOPIC_BLOB_KIND_CLASS, kind);
}

export type TopicEnvironment = 'prod' | 'staging';

/** The containers of the topic blobs, by environment and class. None of them is an AI-topic container (`user-content`, `community`, `staging-community`, ...). */
export const TOPIC_CONTAINERS: Readonly<Record<TopicEnvironment, Readonly<Record<TopicBlobClass, string>>>> = Object.freeze({
  prod: Object.freeze({ private: 'topics', published: 'topics-published' }),
  staging: Object.freeze({ private: 'staging-topics', published: 'staging-topics-published' }),
});
