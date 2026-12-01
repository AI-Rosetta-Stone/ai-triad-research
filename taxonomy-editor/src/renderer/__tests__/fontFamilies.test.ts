// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/971: the bundled fonts only render if the CSS stacks name the family each imported @font-face declares.
// @fontsource-variable/* registers 'Inter Variable' / 'JetBrains Mono Variable' (not 'Inter' / 'JetBrains Mono'), so a
// stack that named only the short family silently fell back to the system font. This pins every @fontsource import in
// index.tsx to a stack that leads with (or contains) its declared family.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const root = path.resolve(__dirname, '..');
const req = createRequire(import.meta.url);
const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const entry = fs.readFileSync(path.join(root, 'index.tsx'), 'utf8');

/** The families a stylesheet's @font-face rules declare. */
function declaredFamilies(css: string): Set<string> {
  const out = new Set<string>();
  for (const m of css.matchAll(/@font-face\s*\{[^}]*?font-family:\s*(['"]?)([^;'"]+)\1\s*;/g)) out.add(m[2].trim());
  return out;
}

function stack(name: string): string[] {
  const m = styles.match(new RegExp(`${name}:\s*([^;]+);`));
  if (!m) throw new Error(`${name} is not declared in styles.css`);
  return m[1].split(',').map(f => f.trim().replace(/^['"]|['"]$/g, ''));
}

const fontsourceImports = [...entry.matchAll(/import\s+'(@fontsource[^']+)'/g)].map(m => m[1]);

describe('bundled font families (t/971)', () => {
  it('index.tsx imports the three bundled font packages', () => {
    expect(fontsourceImports.some(i => i.startsWith('@fontsource-variable/inter'))).toBe(true);
    expect(fontsourceImports.some(i => i.startsWith('@fontsource-variable/jetbrains-mono'))).toBe(true);
    expect(fontsourceImports.some(i => i.startsWith('@fontsource/source-serif-4'))).toBe(true);
  });

  const familiesOf = (spec: string) => declaredFamilies(fs.readFileSync(req.resolve(spec.endsWith('.css') ? spec : `${spec}/index.css`), 'utf8'));
  const declared = new Set(fontsourceImports.flatMap(i => [...familiesOf(i)]));

  it('every declared @font-face family is named by a --font-* stack', () => {
    const named = new Set([...stack('--font-ui'), ...stack('--font-mono'), ...stack('--font-prose')]);
    for (const fam of declared) expect(named, `no stack names '${fam}'`).toContain(fam);
  });

  it("--font-ui and --font-mono lead with the variable family, ahead of the short name", () => {
    expect(stack('--font-ui')[0]).toBe('Inter Variable');
    expect(stack('--font-mono')[0]).toBe('JetBrains Mono Variable');
    expect(declared.has('Inter Variable')).toBe(true);
    expect(declared.has('JetBrains Mono Variable')).toBe(true);
  });

  it('every bundled @font-face avoids long invisible text (font-display swap or optional)', () => {
    for (const spec of fontsourceImports) {
      const css = fs.readFileSync(req.resolve(spec.endsWith('.css') ? spec : `${spec}/index.css`), 'utf8');
      for (const face of css.match(/@font-face\s*\{[^}]*\}/g) ?? []) expect(face).toMatch(/font-display:\s*(swap|optional)/);
    }
  });
});
