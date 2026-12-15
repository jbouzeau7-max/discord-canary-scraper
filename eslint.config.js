// Config ESLint (flat config, ESLint 9). Lancer : npm run lint
const globals = require('globals');

module.exports = [
  {
    ignores: [
      'node_modules/**',
      '.mobile_datamine/**',
      'builds/**',
      'assets/**',
      'data/**',
      'chunks/**',
      'css/**',
      // Worker Cloudflare (module ESM, hors périmètre lint Node CommonJS)
      'relay/**',
      // Fragment injecté dans quests.js (pas un module autonome)
      'scripts/build_quest_v2_snippet.js',
    ],
  },
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.es2021,
      },
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': 'off',
      // Règles de CORRECTION (bugs réels, pas de style). Sans elles, une
      // variable non définie ou une clé dupliquée ne cassait qu'à l'exécution.
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-dupe-class-members': 'error',
      'no-dupe-else-if': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-unreachable-loop': 'error',
      'no-const-assign': 'error',
      'no-func-assign': 'error',
      'no-import-assign': 'error',
      'no-class-assign': 'error',
      'no-self-assign': 'error',
      'no-self-compare': 'error',
      'no-redeclare': 'error',
      'no-shadow-restricted-names': 'error',
      'no-unsafe-finally': 'error',
      'no-unsafe-negation': 'error',
      'no-unsafe-optional-chaining': 'error',
      'no-cond-assign': 'error',
      'no-constant-binary-expression': 'error',
      'no-compare-neg-zero': 'error',
      'no-fallthrough': 'error',
      'no-sparse-arrays': 'error',
      'no-async-promise-executor': 'error',
      'no-loss-of-precision': 'error',
      'no-invalid-regexp': 'error',
      'no-empty-character-class': 'error',
      'no-obj-calls': 'error',
      'no-new-native-nonconstructor': 'error',
      'no-setter-return': 'error',
      'getter-return': 'error',
      'array-callback-return': 'error',
      'for-direction': 'error',
      'use-isnan': 'error',
      'valid-typeof': 'error',
    },
  },
  {
    // Pages statiques GitHub Pages : scripts navigateur.
    files: ['docs/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Les tests assemblent volontairement des tableaux à trous et comparent
    // des littéraux pour vérifier la robustesse des parseurs.
    files: ['test/**/*.js'],
    rules: { 'no-sparse-arrays': 'off', 'no-constant-binary-expression': 'off' },
  },
];
