// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4410 item D (PI decision D, p/548#316): the data-use disclosure for users served by the free Gemini pool.
// The wording is checked by the TL against Google's current Gemini API terms (t/4410#5). Change it only through
// that ticket: this is the one place the copy lives, shared by the banner and the key-settings line.

export const GEMINI_TERMS_URL = 'https://ai.google.dev/gemini-api/terms';

/** The notice after its opening sentence, shared with the helper-steps variant below. */
const FREE_TIER_DATA_USE =
  "With Google's free tier, Google may use what you send " +
  '(your prompts, plus any text the site includes with them) and the responses to improve its products, and human ' +
  "reviewers may read them. Please don't include confidential or personal information.";

export const FREE_TIER_NOTICE = {
  title: 'About the free AI access',
  body: `You're using free Gemini access that this site provides. ${FREE_TIER_DATA_USE}`,
  remedy: 'To keep your prompts out of this, add your own Gemini API key from a Google Cloud project with billing enabled.',
  addKey: 'Add a key',
  acknowledge: 'Got it',
  terms: "Google's terms",
} as const;

/**
 * t/1185 (wording by the TL, p/10#543 and #544): the one-line forms in the merged anonymous bar. The first is the
 * anonymous-mode sentence; the second is added only for a visitor served by the free pool. 'Learn more' expands to
 * FREE_TIER_NOTICE above, unchanged. Change them only through t/4410 / t/1185, like the rest of this file.
 */
export const ANONYMOUS_SHORT_LINE = 'Anonymous: your work is lost when the session ends. Sign in to keep it.';
export const FREE_TIER_SHORT_LINE =
  "AI features use free Gemini access: Google may use your prompts to improve its products, and people may read " +
  "them, so don't include personal or confidential information.";

/**
 * t/3699 (TL ruling t/3699#1 and #4; Settings line by Design, t/3699#3): for a signed-in user with their own key for
 * another provider and none for Gemini, whose helper steps run on the free key. The title, remedy and links are above.
 */
export const HELPER_STEPS_NOTICE_BODY =
  `Some helper steps run on free Gemini access that this site provides, even though you use your own key. ${FREE_TIER_DATA_USE}`;
export const HELPER_STEPS_SETTINGS_LINE =
  'Some helper steps run on free Gemini access that this site provides, even though you use your own key, and Google ' +
  'may use those prompts and responses to improve its products. A Gemini key from a billing-enabled Google project ' +
  'avoids this.';

/** The line for the key-settings page. */
export const FREE_TIER_SETTINGS_LINE =
  'Without your own key, AI features use free Gemini access, and Google may use those prompts and responses to ' +
  'improve its products. A key from a billing-enabled Google project avoids this.';

/** t/1487 (TL wording, t/4410 authority): the free-tier line in Home's debate box. The link text is rendered as a link to Settings > API Keys. */
export const HOME_FREE_TIER_LINE = {
  before: "AI here runs on Google's free Gemini tier: Google may use your prompts to improve its products, and people may read them. Don't paste confidential text. ",
  link: 'Use your own billed key',
  after: ' to opt out.',
} as const;
