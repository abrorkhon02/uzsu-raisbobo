import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', '.design/**', 'eslint.config.mjs', 'ecosystem.config.cjs', 'tests/helpers/ts-worker.cjs', 'lab/*.cjs', 'lab/compare/*.cjs'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'no-console': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['lab/site/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      sourceType: 'module',
      parserOptions: { projectService: false },
      globals: Object.fromEntries(
        ['document', 'window', 'location', 'sessionStorage', 'fetch', 'URLSearchParams', 'btoa', 'setTimeout', 'clearTimeout', 'matchMedia', 'addEventListener', 'innerHeight'].map((name) => [name, 'readonly']),
      ),
    },
  },
  {
    files: ['site/**/*.js', 'site/**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      sourceType: 'module',
      parserOptions: { projectService: false },
      globals: {
        document: 'readonly',
        window: 'readonly',
        location: 'readonly',
        navigator: 'readonly',
        fetch: 'readonly',
        Intl: 'readonly',
        URL: 'readonly',
        Element: 'readonly',
        globalThis: 'readonly',
        process: 'readonly',
      },
    },
  },
  {
    files: ['tests/helpers/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      sourceType: 'module',
      parserOptions: { projectService: false },
      globals: { process: 'readonly', setInterval: 'readonly', clearInterval: 'readonly' },
    },
  },
  {
    // Command-line tools: what they print is their output.
    files: ['scripts/fetch-speech.ts', 'scripts/speech-bench.ts'],
    rules: { 'no-console': 'off' },
  },
);
