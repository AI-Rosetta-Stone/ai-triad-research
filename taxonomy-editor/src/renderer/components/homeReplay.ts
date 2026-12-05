// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1192 (t/1178 Home): the featured closed debate the Home specimen link opens, a community debate Comp-Linguist picked for
// an anonymous reader (TL p/10#546, t/1194). One named place, shared by the Home link and the 'You are viewing an example' bar,
// so the pick changes in one place. `from=home` is the flag that makes the bar show: a reader who opens this debate from the
// community library does not see it.

export const HOME_REPLAY_DEBATE_ID = '953c4d1e-b601-443e-986b-ec6b4486465c';
export const HOME_REPLAY_PATH = `/debate/${HOME_REPLAY_DEBATE_ID}?community=1&from=home`;

// The in-app click: navigation rewrites the URL to the debate's own path (no ?from=home), so the click is also remembered here.
let clickedFromHome = false;
export function markOpenedFromHome(): void { clickedFromHome = true; }
export function clearOpenedFromHome(): void { clickedFromHome = false; }

/** True when the reader came from the Home replay link: this tab's click on it, or a URL that carries ?from=home (a new tab, a pasted link). */
export function openedFromHome(search: string): boolean {
  return clickedFromHome || new URLSearchParams(search).get('from') === 'home';
}
