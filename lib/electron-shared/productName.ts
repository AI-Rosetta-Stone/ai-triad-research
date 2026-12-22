// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The product's name (D-232, PI decision of 2026-12-22; t/2829): 'Rosetta Stone', wherever the product is named. 'AI Triad' is only the AI topic's name (the AI manifest's
 * `topic.name`); 'AI Triad Research' stays only where it names the research project (credits, file headers, the repository). One form, no short form.
 *
 * This is the PRODUCT, not topic data: it never goes in a manifest or a topic context (D-128). Browser-safe, no imports: the renderer, the server and the desktop main
 * process all read it, as do the shared intro copy and the op-ed bylines. productNameGuard.test.ts keeps the retired names out of the source.
 */
export const PRODUCT_NAME = 'Rosetta Stone';
