// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What each view mode shows, for the tooltip on its segment in the page's View control and on each statement's own switch
// (human request, d8). Plain words for readers; the ids are the display modes (text / why / analysis), the labels are Statement / Why / How.

export const VIEW_MODE_HINTS: Record<'text' | 'why' | 'analysis', string> = {
  text: 'Read each statement as it was written.',
  why: 'See what each statement draws on: the taxonomy positions, key terms and intellectual lineage behind it.',
  analysis: 'See how each statement argues: its plan, and its claims with what attacks and supports them.',
};
