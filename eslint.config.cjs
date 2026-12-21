const js = require('@eslint/js')
const ts = require('typescript-eslint')
module.exports = [
  {
    ignores: [
      '**/node_modules/**',
      '**/miniprogram_npm/**',
      'frontend/miniprogram/shared/**',
      'backend/cloudfunctions/*/postgres.cjs',
      'backend/realtime/postgres.cjs',
      'backend/cloudfunctions/orders/dispatch.js',
      'backend/cloudfunctions/*/contracts.js',
      'backend/cloudfunctions/*/vehicle.js',
    ],
  },
  {
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: Object.fromEntries(
        [
          '__dirname',
          'Response',
          'AbortSignal',
          'Buffer',
          'URL',
          'clearInterval',
          'clearTimeout',
          'console',
          'fetch',
          'global',
          'process',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'structuredClone',
        ].map((name) => [name, 'readonly']),
      ),
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
    },
  },
  {
    files: ['scripts/admin-smoke.cjs', 'scripts/test-simulator.cjs'],
    languageOptions: { globals: { document: 'readonly' } },
  },
  {
    files: ['scripts/test-simulator.cjs'],
    languageOptions: { globals: { Component: 'readonly' } },
  },
  {
    files: ['tests/*.cjs'],
    languageOptions: { globals: { wx: 'readonly' } },
  },
  {
    files: ['**/*.ts'],
    languageOptions: { parser: ts.parser },
    plugins: { '@typescript-eslint': ts.plugin },
    rules: {
      'no-debugger': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
    },
  },
]
