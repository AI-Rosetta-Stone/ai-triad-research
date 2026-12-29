// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3706: a save and a reload of the taxonomy files never overlap. Overlapped, the reload can read a file just before the
// save writes it, leaving the page holding an older copy than disk, and every later save is then refused (t/3558).

let running: Promise<void> | null = null;

const settled = (): void => undefined; // the caller of `work` gets the failure; the next in line only waits

/** Run `work` once every earlier save or reload has finished. With nothing running it starts at once. Never call from
 *  inside `work` and await it: the inner call would wait for the outer one. */
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = running ? running.then(work) : work();
  const done: Promise<void> = run.then(settled, settled).then(() => { if (running === done) running = null; });
  running = done;
  return run;
}
