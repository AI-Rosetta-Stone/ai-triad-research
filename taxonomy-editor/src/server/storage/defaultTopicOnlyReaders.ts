// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2899 (design t/2889#2, Security's conditions t/2889#3): the process-wide `fileIO` readers and writers that resolve a file through the LEGACY data config or the process-wide backend,
 * so they are correct for the DEFAULT topic only. A route classed `topic` (routeTopicClasses.ts) must answer from the request topic's own data; a handler module that serves one and
 * still imports a name from this list can hand the default topic's data out under another topic's address (#7828, #8184, t/2875). `__tests__/defaultTopicOnlyGuard.test.ts` fails on
 * such an import unless the module is on that test's allowlist (a reason and a ticket per entry; a change to the allowlist goes to Security as a gate change).
 *
 * ONE list, names only. Adding a reader that resolves through the legacy config means adding its name here, in the same change.
 */

export const DEFAULT_TOPIC_ONLY_READERS: readonly string[] = Object.freeze([
  // the taxonomy directory and its camp files
  'getTaxonomyDir', 'getTaxonomyDirs', 'getActiveTaxonomyDirName', 'isDataAvailable', 'resolveTaxonomyFilePath',
  'readTaxonomyFile', 'readTaxonomyFileRawWithVersion', 'readTaxonomyFileWithVersion', 'writeTaxonomyFile',
  'loadSyntheticCorpus', 'loadSyntheticEmbeddings',
  // the pipeline-generated files of the taxonomy directory
  'readAggregatedCruxes', 'readAggregatedCruxesWithVersion', 'writeAggregatedCruxes', 'readConflictClusters', 'readConflictClustersWithVersion', 'getConflictsDir',
  'readLineageCategories', 'readLineageEnrichments', 'getOrganizationsReadStatus', 'readOrganizations', 'readOrganizationEdges', 'readPolicyRegistry',
  'getEntityRegistryStatus', 'readEntities', 'readEntityRegistry', 'readEntityMentions', 'readContainerMentions',
  'readEdgesFile', 'readEdgesFileWithVersion', 'readEdgesForSaveBaseline', 'writeEdgesFile', 'buildPolicySourceIndex', 'loadDictionary',
  // the sources directory and what is read from it
  'getSourcesDir', 'discoverSources', 'resolveDuplicateOf', 'loadSummary', 'loadSnapshot', 'resolveSourceDocument', 'readSourceDocumentPdf', 'loadSourceCard',
]);
