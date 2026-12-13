import { readFileSync } from 'fs';
import { resolve } from 'path';

// Simple cyclomatic complexity calculator based on control flow statements
function calculateCC(code) {
  // Match patterns that increase complexity
  const patterns = [
    /\bif\s*\(/g,                    // if statements
    /\bfor\s*\(/g,                   // for loops
    /\bwhile\s*\(/g,                 // while loops
    /\bcase\s+/g,                    // switch cases
    /\bcatch\s*\(/g,                 // catch blocks
    /\?\s*[a-zA-Z]/g,                // ternary operator
    /\b&&\s*/g,                      // && operator
    /\b\|\|\s*/g,                    // || operator
  ];
  
  let count = 1; // Base complexity
  const lines = code.split('\n');
  
  for (const line of lines) {
    for (const pattern of patterns) {
      const matches = line.match(pattern);
      if (matches) {
        count += matches.length;
      }
    }
  }
  
  // Also count function declarations and their complexity
  const functions = [];
  const functionRegex = /function\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\}\s*\}?\s*(?=\n|\}|$)/g;
  
  let match;
  while ((match = functionRegex.exec(code)) !== null) {
    const funcName = match[1];
    const funcBody = match[2];
    const funcCC = 1; // Base
    
    // Count control flow in function body
    const funcPatterns = [
      /\bif\s*\(/g,
      /\bfor\s*\(/g,
      /\bwhile\s*\(/g,
      /\bcase\s+/g,
      /\bcatch\s*\(/g,
      /\?\s*[a-zA-Z]/g,
    ];
    
    let funcComplexity = 1;
    for (const pat of funcPatterns) {
      const m = funcBody.match(pat);
      if (m) funcComplexity += m.length;
    }
    
    functions.push({ name: funcName, cc: funcComplexity, startLine: code.substring(0, match.index).split('\n').length });
  }
  
  return { cc: count, functions };
}

const files = [
  'taxonomy-editor/src/renderer/components/taxonomy/PovTab.tsx',
  'summary-viewer/src/renderer/components/KeyPointsPane.tsx',
  'taxonomy-editor/src/renderer/components/shared/Toolbar.tsx',
  'taxonomy-editor/src/renderer/components/sync/SyncDiagnosticsDialog.tsx',
  'taxonomy-editor/src/renderer/bridge/resilience.ts',
  'taxonomy-editor/src/renderer/components/support/SupportCaseForm.tsx',
  'taxonomy-editor/src/server/routes/chat.ts'
];

console.log('Analyzing complexity...\n');

for (const file of files) {
  const absolutePath = resolve(file);
  try {
    const code = readFileSync(absolutePath, 'utf8');
    const result = calculateCC(code);
    
    console.log(`\n=== ${file} ===`);
    console.log(`Total estimated CC: ${result.cc}`);
    console.log('Functions:');
    
    // Sort by complexity descending
    const sorted = result.functions.sort((a, b) => b.cc - a.cc);
    
    for (const func of sorted) {
      const status = func.cc > 10 ? 'OVER' : 'OK';
      console.log(`  Line ${func.startLine}: ${func.name} - CC ${func.cc} [${status}]`);
    }
  } catch (err) {
    console.error(`Error reading ${file}:`, err.message);
  }
}
