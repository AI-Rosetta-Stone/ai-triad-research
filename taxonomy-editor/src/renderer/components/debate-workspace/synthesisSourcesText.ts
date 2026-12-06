// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1201 (t/1196): every string of the "What this drew on" drawer, in one place. Agreed by Design and Comp-Linguist
// on t/1203#3 and #4; edit them there first. None may say the statement is in a document: the data is the nodes the
// debater listed (written by the AI), and the documents recorded for those nodes.

export const DREW_ON_TITLE = 'What this argument drew on';
export const DREW_ON_EXPLANATION = 'The debater listed these taxonomy positions as relevant. The documents under each are the sources recorded for that position; this statement is not quoted from them and may not appear in them.';
export const DREW_ON_NONE_NOTICE = "No source documents are recorded for the taxonomy positions this argument listed. That does not mean it has no source: it may rest on the model's own reasoning, or cite a document directly in its text.";
export const DREW_ON_NO_REFS_NOTICE = "This statement did not list any taxonomy positions. That does not mean it has no source: it may rest on the model's own reasoning, or cite a document directly in its text.";
export const DREW_ON_ALL_FAILED = 'Sources could not be loaded. Try again.';
export const DREW_ON_ROW_FAILED = 'Documents could not be loaded.';
export const DREW_ON_LOADING = 'Loading documents...';
export const DREW_ON_RETRY = 'Try again';
export const DREW_ON_RETRY_ALL = 'Retry all';
export const DREW_ON_CLOSE = 'Close';
export const DREW_ON_FULL_STATEMENT = 'Show full statement';
export const DREW_ON_FEWER_STATEMENT = 'Show less';

/** The link on a position or argument: "What this drew on (3)". */
export const drewOnLinkText = (n: number): string => `What this drew on (${n})`;
/** "What S3 (Safetyist) drew on"; an argument has no S# so it reads "What this Safetyist argument drew on". */
export const drewOnLinkLabel = (camp: string, statementLabel?: string): string =>
  statementLabel ? `What ${statementLabel} (${camp}) drew on` : `What this ${camp} argument drew on`;

// t/1365 (Design spec t/1365#1 item 2): the drawer's structure labels.
export const DREW_ON_THIS_STATEMENT = 'This statement';
/** The AI-written relevance under a position, labelled so it does not read as a source. */
export const DREW_ON_WHY_CITED = 'Why the debater cited this (written by AI)';
export const DREW_ON_MORE = 'More';
export const DREW_ON_LESS = 'Less';
export const DREW_ON_SOURCES_HEADING = 'Sources for this position';
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
/** The counts in words, plain text: "2 documents, 3 references". */
export const sourceCounts = (documents: number, references: number): string =>
  `${plural(documents, 'document')}, ${plural(references, 'reference')}`;
export const groupWithDocuments = (n: number): string => `With documents (${n})`;
export const groupNoSource = (n: number): string => `No source recorded (${n})`;
export const showMoreNodes = (n: number): string => `Show ${n} more`;
