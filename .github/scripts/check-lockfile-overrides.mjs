#!/usr/bin/env node
// .github/scripts/check-lockfile-overrides.mjs
// Fails CI if pnpm-workspace.yaml overrides: diverges from taxonomy-editor/pnpm-lock.yaml.
// Prevents ERR_PNPM_LOCKFILE_CONFIG_MISMATCH in the Dockerfile prod-deps stage (t/2188).
//
// Fix: node scripts/sync-standalone-lockfile.mjs

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function stripQuotes(s) { return s.replace(/^['"]|['"]$/g, '') }

export function parseOverrides(content, label) {
  const lines = content.split('\n')
  const overrides = {}
  let inOverrides = false
  for (const line of lines) {
    if (/^overrides:\s*$/.test(line)) { inOverrides = true; continue }
    if (inOverrides) {
      if (line.length > 0 && !/^\s/.test(line)) break
      if (!line.trim()) continue
      // Skip YAML comment lines: the entry regex below matches ANY indented
      // "key: value", including a comment like "# Transitive: sharp <- …" whose
      // colon-space would be mis-parsed as a phantom override key (false CI red;
      // t/3440 / t/3445). A comment's first non-whitespace char is '#'.
      if (line.trim().startsWith('#')) continue
      const m = line.match(/^\s+(.+?)\s*:\s+(.+?)\s*$/)
      if (m) overrides[stripQuotes(m[1].trim())] = stripQuotes(m[2].trim())
    }
  }
  if (!inOverrides) { console.error(`no overrides: block in ${label}`); process.exit(1) }
  return overrides
}

// t/1041: the keys of a top-level patchedDependencies: block (workspace maps key to a patch path, the lockfile maps
// key to a hash, so only the keys can be compared). An absent block is an empty list.
export function parsePatchedKeys(content) {
  const keys = []
  let inBlock = false
  for (const line of content.split('\n')) {
    if (/^patchedDependencies:\s*$/.test(line)) { inBlock = true; continue }
    if (inBlock) {
      if (line.length > 0 && !/^\s/.test(line)) break
      if (!line.trim() || line.trim().startsWith('#')) continue
      const m = line.match(/^\s+(.+?)\s*:\s+\S/)
      if (m) keys.push(stripQuotes(m[1].trim()))
    }
  }
  return keys.sort()
}

// Compare the two override maps; returns an array of mismatch descriptors.
export function diffOverrides(wsOverrides, lfOverrides) {
  const allKeys = new Set([...Object.keys(wsOverrides), ...Object.keys(lfOverrides)])
  const mismatches = []
  for (const key of allKeys) {
    const ws = wsOverrides[key]
    const lf = lfOverrides[key]
    if (ws !== lf) mismatches.push({ key, workspace: ws ?? '(missing)', lockfile: lf ?? '(missing)' })
  }
  return { mismatches, keyCount: allKeys.size }
}

// Main-guard: only run the CLI check when invoked directly, so importing this
// module for tests does not read files / call process.exit.
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('.github/scripts/check-lockfile-overrides.mjs')) {
  const root = process.cwd()
  const wsOverrides = parseOverrides(
    readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'),
    'pnpm-workspace.yaml',
  )
  const lfOverrides = parseOverrides(
    readFileSync(join(root, 'taxonomy-editor', 'pnpm-lock.yaml'), 'utf8'),
    'taxonomy-editor/pnpm-lock.yaml',
  )

  const { mismatches, keyCount } = diffOverrides(wsOverrides, lfOverrides)

  const wsPatched = parsePatchedKeys(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))
  const lfPatched = parsePatchedKeys(readFileSync(join(root, 'taxonomy-editor', 'pnpm-lock.yaml'), 'utf8'))
  if (wsPatched.join('\n') !== lfPatched.join('\n')) {
    console.error('FAIL: pnpm-workspace.yaml patchedDependencies != taxonomy-editor/pnpm-lock.yaml patchedDependencies')
    console.error('Fix:  node scripts/sync-standalone-lockfile.mjs')
    console.error(`  workspace=[${wsPatched.join(', ')}]  lockfile=[${lfPatched.join(', ')}]`)
    process.exit(1)
  }

  if (mismatches.length > 0) {
    console.error('FAIL: pnpm-workspace.yaml overrides != taxonomy-editor/pnpm-lock.yaml overrides')
    console.error('Fix:  node scripts/sync-standalone-lockfile.mjs')
    console.error('')
    for (const { key, workspace, lockfile } of mismatches)
      console.error(`  ${key}:  workspace=${workspace}  lockfile=${lockfile}`)
    process.exit(1)
  }

  console.log(`OK: overrides in sync (${keyCount} entries, ${wsPatched.length} patched)`)
}
