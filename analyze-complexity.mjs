import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Files to analyze - map to correct package
const files = [
  { path: 'taxonomy-editor/src/server/routes/chat.ts', pkg: 'taxonomy-editor' },
  { path: 'taxonomy-editor/src/renderer/components/taxonomy/PovTab.tsx', pkg: 'taxonomy-editor' },
  { path: 'summary-viewer/src/renderer/components/KeyPointsPane.tsx', pkg: 'summary-viewer' },
  { path: 'taxonomy-editor/src/renderer/components/shared/Toolbar.tsx', pkg: 'taxonomy-editor' },
  { path: 'taxonomy-editor/src/renderer/utils/convergenceScoring.ts', pkg: 'taxonomy-editor' },
  { path: 'taxonomy-editor/src/renderer/components/organizations/OrganizationDetail.tsx', pkg: 'taxonomy-editor' },
  { path: 'taxonomy-editor/src/renderer/components/sync/SyncDiagnosticsDialog.tsx', pkg: 'taxonomy-editor' },
  { path: 'taxonomy-editor/src/renderer/bridge/resilience.ts', pkg: 'taxonomy-editor' },
  { path: 'taxonomy-editor/src/renderer/components/support/SupportCaseForm.tsx', pkg: 'taxonomy-editor' }
];

const worktreePath = 'C:/Users/jsnov/repos/ai-triad-research/.worktrees/cc10-refactor';

// Function to run ESLint on a file
function runESLint(filePath, pkgDir) {
  const eslintBin = path.join(worktreePath, pkgDir, 'node_modules', '.bin', 'eslint.js');
  try {
    const result = execSync(
      `node "${eslintBin}" --format json --rule 'complexity/error: ["error", {"max": 15}]' "${filePath}"`,
      { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
    return JSON.parse(result);
  } catch (err) {
    if (err.stdout) console.error('STDOUT:', err.stdout);
    if (err.stderr) console.error('STDERR:', err.stderr);
    return null;
  }
}

console.log('Analyzing complexity for 9 files...\n');

for (const file of files) {
  const fullPath = path.join(worktreePath, file.path);
  console.log(`\n=== ${file.path} ===`);
  
  if (!fs.existsSync(fullPath)) {
    console.log('  File not found!');
    continue;
  }
  
  const content = fs.readFileSync(fullPath, 'utf8');
  const lines = content.split('\n').length;
  console.log(`  Lines: ${lines}`);
  
  const result = runESLint(fullPath, file.pkg);
  if (result && result[0] && result[0].messages) {
    const overLimit = result[0].messages.filter(m => m.ruleId === 'complexity' && m.level === 'error');
    if (overLimit.length === 0) {
      console.log('  All functions pass CC <= 15');
    } else {
      console.log('  Functions exceeding CC > 15:');
      for (const msg of overLimit) {
        console.log(`    - ${msg.ruleId}: ${msg.message} at line ${msg.line}`);
      }
    }
  }
}
