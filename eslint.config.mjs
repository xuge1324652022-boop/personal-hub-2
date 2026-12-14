// @ts-check
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/target/**',
      '**/src-tauri/gen/**',
      // prebuild 脚本按 npm 锁定版本暂存的第三方产物，不参与 lint
      '**/src-tauri/resources/**',
      '**/precompiled/**',
      '**/__tests__/**',
      '**/*.test.ts',
      '**/*.test.tsx',
      'scripts/**',
      'supabase/functions/**',
      '**/temp/**',
      '**/.temp/**',
      '.mimosa/**',
      '.zcode/**',
      '.workbuddy-ai/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // TS 的标识符检查由 tsc 负责，no-undef 在 TS 文件里只会误报（官方建议关闭）
      'no-undef': 'off',
      // 存量代码体量大，先以 error 级只保留高置信规则，风格类项后续再收紧
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['apps/desktop/src/**/*.tsx'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
);
