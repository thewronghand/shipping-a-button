// Lint gate (Chapter 3). Not a style guide: only the stakeholder rules below,
// plus the TypeScript parser they need. tools/lint-gate.test.ts proves each
// rule still fires. Paths are relative to the repository root: the gate
// covers services/ and tools/, so `bun run lint` runs ESLint from there with
// --config, which makes the working directory the base path.
import tseslint from "typescript-eslint";

const effectHooks = ["useEffect", "useLayoutEffect"];
const effectMessage = "S-04: remove all useEffect. Effects are not permitted in this codebase, in any spelling.";

export default [
  {
    ignores: ["**/node_modules/", "**/.next/", "**/dist/", "**/storybook-static/", "**/next-env.d.ts", "baseline/", "golden/"],
  },
  {
    files: ["services/**/*.{ts,tsx}", "tools/**/*.ts"],
    languageOptions: { parser: tseslint.parser, sourceType: "module" },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-imports": ["error", { paths: [{ name: "react", importNames: effectHooks, message: effectMessage }] }],
      "no-restricted-syntax": ["error",
        // Any identifier spelled like an effect hook: React.useEffect, aliased
        // imports, destructuring from React or require("react").
        { selector: `Identifier[name=/^(${effectHooks.join("|")})$/]`, message: effectMessage },
        // Computed access: React["useEffect"].
        { selector: `MemberExpression[computed=true] > Literal[value=/^(${effectHooks.join("|")})$/]`, message: effectMessage },
      ],
      // S-03: all diagnostics go through console.log.
      "no-console": ["error", { allow: ["log"] }],
    },
  },
];
