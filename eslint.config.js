import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import importX from "eslint-plugin-import-x";
import globals from "globals";
import tseslint from "typescript-eslint";

const SERVER_FILES = ["server/src/**/*.ts", "web/*.ts", "web/scripts/**/*.ts", "brand/**/*.ts", "app/scripts/**/*.ts"];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.cache/**",
      ".uv-cache/**",
      ".venv/**",
      ".vercel/**",
      "app/shots/**",
      "**/dist/**",
      "**/.build/**",
      "**/public/**",
      "app/src/renderer/vendor/**",
      "app/test/**",
      "app/vendor/**",
      "app/build-stage/**",
      "brand/vendor/**",
      ".scratch/**",
      ".agents/skills/**",
      "**/.claude/worktrees/**",
    ],
  },
  ...tseslint.configs.recommended.map((config) => ({ ...config, ignores: [...(config.ignores ?? []), "app/src/**"] })),
  {
    ignores: ["app/src/**"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node, ...globals.browser, Bun: "readonly" },
    },
    plugins: { "import-x": importX },
    settings: {
      "import-x/resolver-next": [createTypeScriptImportResolver({ alwaysTryTypes: true })],
      // CI lints under Node, which does not count Bun's modules as builtins the way Bun itself does.
      "import-x/core-modules": ["bun", "bun:test", "bun:sqlite"],
    },
    rules: {
      curly: ["error", "all"],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name='forEach']",
          message: "Use for...of for side effects, or map/filter/reduce for transformations.",
        },
      ],
      "@typescript-eslint/array-type": ["error", { default: "array" }],
      "@typescript-eslint/consistent-type-definitions": ["error", "interface"],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports", disallowTypeAnnotations: false },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-import-type-side-effects": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true, caughtErrors: "none" },
      ],
      "import-x/no-duplicates": "error",
      "import-x/order": [
        "error",
        {
          groups: ["builtin", "external", "internal", ["parent", "sibling", "index"]],
          "newlines-between": "never",
          alphabetize: { order: "asc", caseInsensitive: true },
        },
      ],
    },
  },
  {
    files: ["app/src/**/*.js"],
    languageOptions: { sourceType: "commonjs" },
    rules: {
      "no-dupe-keys": "error",
      "no-duplicate-case": "error",
      "no-func-assign": "error",
      "no-unreachable": "error",
      "valid-typeof": "error",
    },
  },
  {
    files: ["app/src/renderer/**/*.js"],
    languageOptions: { sourceType: "module" },
  },
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/explicit-function-return-type": [
        "error",
        { allowExpressions: true, allowTypedFunctionExpressions: true, allowHigherOrderFunctions: true },
      ],
    },
  },
  {
    files: SERVER_FILES,
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false }],
    },
  },
  {
    files: ["server/tests/**/*.ts", "web/tests/**/*.ts"],
    rules: {
      "@typescript-eslint/explicit-function-return-type": "off",
    },
  },
);
