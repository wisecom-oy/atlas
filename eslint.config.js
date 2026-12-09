import tseslint from 'typescript-eslint';
import checkFile from 'eslint-plugin-check-file';
import sonarjs from 'eslint-plugin-sonarjs';
import prettierConfig from 'eslint-config-prettier';
import globals from 'globals';

const sonarjs_code_smell_rules = {
  'sonarjs/cognitive-complexity': ['error', 15],
  'sonarjs/no-identical-functions': 'error',
  'sonarjs/no-duplicated-branches': 'error',
  'sonarjs/no-all-duplicated-branches': 'error',
  'sonarjs/no-identical-expressions': 'error',
  'sonarjs/no-redundant-jump': 'error',
  'sonarjs/no-unused-collection': 'error',
};

/**
 * Type-aware rules. The promise and throw rules are clean today and only guard against regressions.
 * The no-unsafe-* rules catch values that arrive untyped from JSON.parse and the Microsoft Graph
 * client. Adapters convert those responses to declared shapes before the values reach services.
 */
const type_aware_rules = {
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
  '@typescript-eslint/only-throw-error': 'error',
  '@typescript-eslint/prefer-promise-reject-errors': 'error',
  '@typescript-eslint/no-unsafe-assignment': 'error',
  '@typescript-eslint/no-unsafe-member-access': 'error',
  '@typescript-eslint/no-unsafe-call': 'error',
  '@typescript-eslint/no-unsafe-return': 'error',
  '@typescript-eslint/no-unsafe-argument': 'error',
  '@typescript-eslint/no-unnecessary-type-assertion': 'error',
};

/** The 80-line function limit, shared by package sources and `tools/` (#1043). */
const function_length_rule = {
  'max-lines-per-function': [
    'error',
    { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true },
  ],
};

/**
 * Structural conventions from `.claude/CLAUDE.md` that nothing checked before.
 * Folder naming, relative imports and the function length limit are errors
 * because the tree is clean of all three.
 */
const structural_convention_rules = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        {
          group: ['./*', '../*'],
          message: 'Use the @/ path alias instead of a relative import.',
        },
      ],
    },
  ],
  'check-file/folder-naming-convention': ['error', { '**/': 'KEBAB_CASE' }],
  // A spread passes every element as a call argument, and V8 throws a RangeError past its
  // argument limit (about 125k), which entry arrays from large folders and libraries reach.
  'no-restricted-syntax': [
    'error',
    {
      selector: "CallExpression[callee.property.name='push'] > SpreadElement",
      message:
        'Spreading into push throws RangeError on large arrays. Use append_all from @wisecom/atlas-core/utils/append-all.',
    },
    {
      selector: "CallExpression[callee.property.name='unshift'] > SpreadElement",
      message:
        'Spreading into unshift throws RangeError on large arrays. Build a new array instead: [...items, ...target] has no argument limit.',
    },
  ],
  ...function_length_rule,
  // Run-scoped values travel in a context object, not as a run of positional IDs (#1042).
  'max-params': ['error', 6],
};

export default tseslint.config(
  {
    ignores: ['dist/', '**/dist/', 'node_modules/', '**/node_modules/', 'coverage/', '*.config.*'],
  },
  ...tseslint.configs.recommended,
  {
    files: ['packages/*/src/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        // projectService resolves each file to its nearest tsconfig.json, the same one tsc uses.
        // The former `project` glob assigned some files to a program where workspace packages
        // did not resolve, which produced hundreds of "could not be resolved" no-unsafe hits.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'check-file': checkFile,
      sonarjs,
    },
    rules: {
      ...sonarjs_code_smell_rules,
      ...structural_convention_rules,
      ...type_aware_rules,
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
      'check-file/filename-naming-convention': [
        'error',
        { '**/*.{ts,tsx}': 'KEBAB_CASE' },
        { ignoreMiddleExtensions: true },
      ],
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'variable',
          format: ['snake_case', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'function',
          format: ['snake_case', 'camelCase'],
        },
        {
          selector: 'parameter',
          format: ['snake_case'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'typeLike',
          format: ['PascalCase'],
        },
        {
          selector: 'enumMember',
          format: ['UPPER_CASE'],
        },
        {
          selector: 'classProperty',
          format: ['snake_case', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'classMethod',
          format: ['snake_case', 'camelCase'],
        },
        {
          selector: 'objectLiteralProperty',
          format: null,
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/explicit-function-return-type': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unnecessary-type-constraint': 'warn',
      '@typescript-eslint/no-wrapper-object-types': 'warn',
    },
  },
  {
    files: ['packages/*/tests/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        project: ['./packages/*/tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'check-file': checkFile,
      sonarjs,
    },
    rules: {
      ...sonarjs_code_smell_rules,
      'sonarjs/cognitive-complexity': 'off',
      'sonarjs/no-identical-functions': 'off',
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
      'check-file/filename-naming-convention': [
        'error',
        { '**/*.ts': 'KEBAB_CASE' },
        { ignoreMiddleExtensions: true },
      ],
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'variable',
          format: ['snake_case', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'function',
          format: ['snake_case', 'camelCase'],
        },
        {
          selector: 'parameter',
          format: ['snake_case'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'typeLike',
          format: ['PascalCase'],
        },
        {
          selector: 'enumMember',
          format: ['UPPER_CASE'],
        },
        {
          selector: 'classProperty',
          format: ['snake_case', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'classMethod',
          format: ['snake_case', 'camelCase'],
        },
        {
          selector: 'objectLiteralProperty',
          format: null,
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unnecessary-type-constraint': 'warn',
      '@typescript-eslint/no-wrapper-object-types': 'warn',
    },
  },
  {
    files: ['packages/cli/src/**/*.{ts,tsx}'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['packages/**/*.tsx'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'variable',
          format: ['snake_case', 'UPPER_CASE', 'PascalCase'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'variable',
          modifiers: ['destructured'],
          format: null,
        },
        {
          selector: 'function',
          format: ['snake_case', 'camelCase', 'PascalCase'],
        },
        {
          selector: 'parameter',
          format: ['snake_case'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'parameter',
          modifiers: ['destructured'],
          format: null,
        },
        {
          selector: 'typeLike',
          format: ['PascalCase'],
        },
        {
          selector: 'objectLiteralProperty',
          format: null,
        },
      ],
    },
  },
  {
    files: ['packages/sdk/src/**/*.ts'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off',
    },
  },
  {
    // Developer tooling outside the workspace packages. Not type-aware, since the scripts are
    // plain JavaScript; the complexity and size limits match packages/, because graph-tap's
    // redactor decides what tenant data reaches a public issue and deserves the same review bar
    // (#1048).
    files: ['tools/**/*.{mjs,cjs,js,ts}'],
    plugins: { sonarjs },
    rules: {
      ...sonarjs_code_smell_rules,
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
      ...function_length_rule,
    },
  },
  {
    // Nothing type-checks the plain scripts, so a call to a name that no longer exists would only
    // surface at run time (#1120). ESM scripts get Node's built-in globals without the CommonJS
    // wrapper names (`__dirname`, `require`), which are undefined in ESM. The TypeScript under
    // tools/perf is left to its own `tsc --noEmit`, as typescript-eslint advises.
    files: ['tools/**/*.{mjs,cjs,js}'],
    languageOptions: {
      globals: globals.nodeBuiltin,
    },
    rules: {
      'no-undef': 'error',
    },
  },
  {
    files: ['tools/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: globals.node,
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  prettierConfig,
);
