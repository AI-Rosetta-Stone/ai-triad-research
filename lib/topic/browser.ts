// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The browser-safe entry of lib/topic (t/1944#13): the schema, the parser, createTopicContext, the built-in manifest and the one
 * built-in context. A renderer imports this file; `index.ts` also re-exports the loader and the readers (node:crypto, node:fs),
 * which a renderer bundle cannot take. browserSafe.test.ts fails if anything reachable from here imports a node: module or a file
 * that does, and if lib/debate/errors.ts (imported by the context and the parser) stops being a leaf: lib/debate importing
 * lib/topic must not make a cycle, so errors.ts must keep importing nothing.
 */

export * from './schema.js';
export { MIGRATIONS, parseTopicManifest, parseTopicManifestResult, type TopicIssue, type TopicParseResult } from './parse.js';
export { BDI_CATEGORIES, assertPackDir, assertPackPath, createTopicContext, type CampInfo, type PersonaFile, type TopicContent, type TopicContext } from './context.js';
export {
  PAGE_CONTEXT_NO_PACK_LAYOUT, PublicTopicSchema, createPageTopicContext, parsePublicTopic, toPublicTopic,
  type PageCampInfo, type PageCampVariant, type PageTopicContext, type PublicCamp, type PublicTopic,
} from './pageContext.js';
export * from './wordingExports.js';
export { BUILTIN_AI_MANIFEST } from './builtinAi.js';
export { BUILTIN_AI_CONTEXT, BUILTIN_PACK_ROOT } from './builtinContext.js';
export { BUILTIN_AI_DOMAIN_SHORT_NAME, builtinAiPromptWording } from './builtinAiWording.js';
export { checkConflictDocument, checkPovTaxonomyDocument, checkSituationsDocument, type CampSource, type TopicDocProblem } from './documentCheck.js';
export { RESERVED_TOPIC_IDS, SITE_WIDE_TOPIC, assertTopicId, isTopicId, topicKey } from './topicId.js';
export {
  SITE_TOPICS_ERROR_CODES, SiteTopicListSchema, SiteTopicSchema, parseSiteTopicList, parseSiteTopicListResult, siteTopicsById,
  type SiteTopic, type SiteTopicList, type SiteTopicsErrorCode, type SiteTopicsIssue, type SiteTopicsParseResult,
} from './siteTopics.js';
