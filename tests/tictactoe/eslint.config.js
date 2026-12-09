'use strict';
const js = require('@eslint/js');
const globals = require('globals');
const html = require('eslint-plugin-html');

module.exports = [
  { ignores: ['**/node_modules/**'] },
  {
    // Browser/Node module: tictactoe/matchmaking.js (UMD, classic script)
    files: ['tictactoe/matchmaking.js'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2018, sourceType: 'script', globals: { ...globals.browser, ...globals.node } },
    rules: { ...js.configs.recommended.rules, eqeqeq: 'error', 'no-unused-vars': ['error', { caughtErrors: 'none' }] }
  },
  {
    // Inline script of tictactoe/index.html (large pre-existing script: lint for real errors, not style)
    files: ['tictactoe/index.html'],
    plugins: { html },
    languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: {
      ...globals.browser, TttMatchmaking: 'readonly', ETINGI_CONFIG: 'readonly',
      // elements with these ids are used as globals by the existing script (named access on window)
      pvp: 'readonly', pvc: 'readonly', pon: 'readonly', sx: 'readonly', so: 'readonly', sd: 'readonly'
    } },
    rules: { ...js.configs.recommended.rules, 'no-empty': ['error', { allowEmptyCatch: true }], 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }] }
  },
  {
    files: ['tests/tictactoe/**/*.js'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser, net: 'readonly', mode: 'readonly', send: 'readonly', board: 'writable', render: 'readonly', quick: 'readonly', dispatchEvent: 'readonly' } }
  }
];
