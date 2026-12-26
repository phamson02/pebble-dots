const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  {
    languageOptions: {sourceType: 'commonjs', globals: globals.node},
    rules: {
      'no-unused-vars': ['error', {caughtErrorsIgnorePattern: '^_$'}],
      // Control characters separate the fields of messages sent to the watch.
      'no-control-regex': 'off'
    }
  },
  {
    files: ['src/pkjs/**/*.js'],
    languageOptions: {
      globals: {
        ...Object.fromEntries(Object.keys(globals.node).map(name => [name, 'off'])),
        ...globals.browser, ...globals.commonjs, Pebble: 'readonly'
      }
    }
  }
];
