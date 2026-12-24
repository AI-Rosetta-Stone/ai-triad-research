// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3153: where the built page is. A packed app carries it inside app.asar (the app path), not under the repo
// layout; loading it from PROJECT_ROOT worked only when the packed app was run from inside a checkout.
// No Electron import: unit-testable.

import path from 'path';

export function rendererIndexPath(app: { isPackaged: boolean; getAppPath(): string }, projectRoot: string): string {
  return app.isPackaged
    ? path.join(app.getAppPath(), 'dist', 'renderer', 'index.html')
    : path.join(projectRoot, 'taxonomy-editor', 'dist', 'renderer', 'index.html');
}
