#!/usr/bin/env node
import { ESLint } from 'eslint';
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';

const files = [
  'taxonomy-editor/src/renderer/components/taxonomy/PovTab.tsx',
  'summary-viewer/src/renderer/components/KeyPointsPane.tsx',
  'taxonomy-editor/src/renderer/components/shared/Toolbar.tsx',
  'taxonomy-editor/src/renderer/components/sync/SyncDiagnosticsDialog.tsx',
  'taxonomy-editor/src/renderer/bridge/resilience.ts',
  'taxonomy-editor/src/renderer/components/support/SupportCaseForm.tsx',
  'taxonomy-editor/src/server/routes/chat.ts'
];

const eslint = new ESLint({
  overrideConfig: {
    rules: {
      'complexity': ['error', { max: 10 }]
    }
  }
});

async function main() {
  console.log('Checking complexity for files...\n');
  
  for (const file of files) {
    const absPath = resolve(file);
    try {
      const code = readFileSync(absPath, 'utf8');
      const results = await eslint.lintText(code, { filePath: absPath });
      
      console.log(`\n=== ${file} ===`);
      let hasIssues = false;
      for (const result of results) {
        for (const msg of result.messages) {
          if (msg.ruleId === 'complexity') {
            hasIssues = true;
            const node = msg.node;
            const name = node?.name || node?.id?.name || 'unknown';
            console.log(`  Line ${msg.line}:${msg.column} - ${msg.message} (function: ${name})`);
          }
        }
      }
      if (!hasIssues) {
        console.log('  No complexity issues found');
      }
    } catch (err) {
      console.error(`Error checking ${file}:`, err.message);
    }
  }
}

main().catch(console.error);
