import tseslint from 'typescript-eslint';
export default [
  ...tseslint.configs.base,
  { rules: { complexity: ['error', { max: 10 }] } },
];
