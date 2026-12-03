// Throwaway measurement: report per-function McCabe complexity (ESLint built-in) for one file.
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';

const PNPM = 'C:/Users/jsnov/repos/ai-triad-research/node_modules/.pnpm/';
const { Linter } = await import(pathToFileURL(PNPM + 'eslint@10.15.0_jiti@2.7.0_supports-color@10.2.2/node_modules/eslint/lib/api.js').href);
const tseslint = (await import(pathToFileURL(PNPM + 'typescript-eslint@8.73.0_es_7dd3baf297edb700120af93ed28a621d/node_modules/typescript-eslint/dist/index.js').href)).default;

const file = process.argv[2];
const code = readFileSync(file, 'utf8');
const linter = new Linter({ configType: 'flat' });
const results = linter.verify(code, {
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } },
  rules: { complexity: ['error', { max: 0 }] },
});
for (const m of results) {
  if (m.ruleId === 'complexity') {
    const n = (m.message.match(/complexity of (\d+)/) || [])[1];
    console.log(`line ${m.line}\tcc ${n}\t${m.message}`);
  }
}
