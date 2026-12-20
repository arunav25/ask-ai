import js from '@eslint/js'
import vue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'data/**', 'coverage/**', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...vue.configs['flat/essential'],
  {
    files: ['**/*.vue'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { 'vue/no-v-html': 'error' },
  },
  {
    // Browser tests wait on web-first assertions and expect.poll. A fixed sleep is a flaky wait.
    files: ['e2e/**/*.ts'],
    rules: {
      'no-restricted-properties': ['error', { property: 'waitForTimeout', message: 'Use a web-first assertion or expect.poll, not a fixed sleep.' }],
      'no-restricted-globals': ['error', { name: 'setTimeout', message: 'Use a web-first assertion or expect.poll, not a timer.' }],
    },
  },
)
