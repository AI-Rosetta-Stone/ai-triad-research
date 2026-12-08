// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1553: at 390 (a 318 px column) the three camp tabs overflowed the column, clipping Skeptic and making the reader shell scroll sideways. jsdom has no
// layout, so this guards the two CSS rules that fixed it (measured in the packed app: strip and shell scrollWidth == clientWidth at 390 and 360):
// tabs may shrink, and a narrow window takes tighter tab padding.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(__dirname, 'OpEdReader.css'), 'utf8');

describe('op-ed camp tab strip on a narrow window (t/1553)', () => {
  it('lets a tab shrink below its content width', () => {
    expect(css).toMatch(/\.oped-tab\s*\{\s*min-width:\s*0;\s*\}/);
  });
  it('tightens the strip and the tab padding under 480px', () => {
    const m = /@media \(max-width: 480px\) \{([^}]*\}[^}]*)\}/.exec(css);
    expect(m).toBeTruthy();
    expect(m![1]).toMatch(/\.oped-tabstrip \{[^}]*padding: 0 0\.5rem/);
    expect(m![1]).toMatch(/\.oped-tab \{[^}]*padding: 0\.5rem 0\.4rem/);
  });
});
