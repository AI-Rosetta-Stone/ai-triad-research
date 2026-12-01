// Loads `url` as a full document in this tab (a real navigation, not a fragment change).
// Its own module so tests can mock it: jsdom's `location.assign` is unforgeable and can't be
// spied on (Quality's #5673 follow-up, t/843).
export function loadDocument(url: string): void {
  window.location.assign(url);
}
