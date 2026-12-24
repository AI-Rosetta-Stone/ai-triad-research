// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

export * from './schema.js';
export { MIGRATIONS, parseTopicManifest, parseTopicManifestResult, type TopicIssue, type TopicParseResult } from './parse.js';
export { BDI_CATEGORIES, assertPackDir, assertPackPath, createTopicContext, type CampInfo, type PersonaFile, type TopicContent, type TopicContext } from './context.js';
export { createBackendTopicReader, createFsTopicReader, type TopicByteReader, type TopicReader } from './reader.js';
export {
  TOPIC_MANIFEST_FILE, TOPIC_MANIFEST_UNAVAILABLE, createTopicLoader,
  type TopicLoadOptions, type TopicLoader, type TopicLoaderOptions, type TopicLoaderStats, type TopicWarnLevel,
} from './loader.js';
export {
  PAGE_CONTEXT_NO_PACK_LAYOUT, PublicTopicSchema, createPageTopicContext, parsePublicTopic, toPublicTopic,
  type PageCampInfo, type PageCampVariant, type PageTopicContext, type PublicCamp, type PublicTopic,
} from './pageContext.js';
export { BUILTIN_AI_MANIFEST } from './builtinAi.js';
export { BUILTIN_AI_CONTEXT, BUILTIN_PACK_ROOT } from './builtinContext.js';
export { BUILTIN_AI_DOMAIN_SHORT_NAME, builtinAiPromptWording } from './builtinAiWording.js';
export {
  CampProfileSchema, FLAGGED_KINDS, NODE_ORIGINS, RUN_OUTCOMES, SETUP_FILES, STAGE_IDS, STAGE_STATES, SetupFlowSchema, SetupScopeSchema, SetupSubtopicsSchema, SetupThresholdsSchema, campProfilePath,
  type CampProfile, type NodeOrigin, type SetupFlow, type SetupScope, type SetupStage, type SetupSubtopics, type StageId,
} from './setupSchema.js';
export { packFolderState, readSetupThresholds, type PackFolderState, type SetupWarn } from './setupState.js';
export { generateSetupJsonSchemas, generateIntroJsonSchema, generateTopicJsonSchema, generateWordingJsonSchema } from './jsonSchema.js';
export * from './wordingExports.js';
export { checkConflictDocument, checkPovTaxonomyDocument, checkSituationsDocument, type CampSource, type TopicDocProblem } from './documentCheck.js';
export { RESERVED_TOPIC_IDS, SITE_WIDE_TOPIC, assertTopicId, isTopicId, topicKey } from './topicId.js';
export {
  SITE_TOPICS_ERROR_CODES, SiteTopicListSchema, SiteTopicSchema, parseSiteTopicList, parseSiteTopicListResult, siteTopicsById,
  type SiteTopic, type SiteTopicList, type SiteTopicsErrorCode, type SiteTopicsIssue, type SiteTopicsParseResult,
} from './siteTopics.js';
