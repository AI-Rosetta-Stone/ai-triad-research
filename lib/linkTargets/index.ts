// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Public surface of lib/linkTargets (t/1620): search, registry loaders, and the live registry writers.
export * from './types.js';
export { entityToItem, orgToItem, termToItem, lineageToItem, lineageItemsFromFile, lineageRowDescription } from './items.js';
export { loadLinkRegistries, fileLinkSources } from './loadLinkRegistries.js';
export { searchLinkTargets, LINK_SEARCH_LIMIT, type EntityVectorInputs } from './searchLinkTargets.js';
export {
  addToRegistry, addEntity, addOrganization, addVocabularyTerm, isRefusal, glossaryAddKey, debateRefOf, COINED_BY,
  type LinkPaths, type AddInput, type AddOptions, type AddResult, type AddRefusal, type AddKind, type AuditEvent,
} from './addEntry.js';
export { rejectedNameMatches, type RejectableEntity, type RejectedMatch } from './rejectedMatches.js';
export { reverseAdd, type ReverseDeps, type ReverseOptions, type ReverseResult, type ReverseSelector, type InboundLink } from './reverseAdd.js';
export { aliasBlockReason, aliasBlockRule, checkName, checkNames, NAME_REASONS, type NameRule, type NameCheck } from '../entities/nameRules.js';
