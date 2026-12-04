// Lint gate (Chapter 3). Not a style guide: only the stakeholder rules below,
// plus the TypeScript parser they need. tools/lint-gate.test.ts proves each
// rule still fires. Paths are relative to the repository root: the gate
// covers services/ and tools/, so `bun run lint` runs ESLint from there with
// --config, which makes the working directory the base path.
import tseslint from "typescript-eslint";

const effectHooks = ["useEffect", "useLayoutEffect", "useInsertionEffect"];
const effectMessage = "S-04: remove all useEffect. Effects are not permitted in this codebase, in any spelling.";
const consoleMessage = "S-03: all diagnostics go through console.log. Call console.log directly; do not take console apart or reach it through another object.";

// True for a binding of the React module object: `import React from "react"`,
// `import * as React from "react"` or `const React = require("react")`.
// Aliases (`const R = React`) are followed by the rule below.
function isReactModule(variable) {
  return variable.defs.some((def) => {
    if (def.type === "ImportBinding") return def.parent.source.value === "react" && def.node.type !== "ImportSpecifier";
    if (def.type !== "Variable" || def.node.id.type !== "Identifier" || def.node.init === null) return false;
    const init = def.node.init;
    return init.type === "CallExpression" && init.callee.type === "Identifier" && init.callee.name === "require"
      && init.arguments[0]?.type === "Literal" && init.arguments[0].value === "react";
  });
}

// Local rules for what no-restricted-syntax cannot express, because they need
// to know what an identifier is bound to.
const gate = {
  rules: {
    // S-04: no computed member access on the React module object at all
    // (React["useEffect"], React[`useEffect`], React["use" + "Effect"],
    // React[name]), and no computed key when destructuring it. The hook names
    // are then the only way in, and those are forbidden below.
    "react-computed-access": {
      meta: { type: "problem", schema: [] },
      create(context) {
        const reported = new Set();
        const visit = (variable, seen) => {
          if (seen.has(variable)) return;
          seen.add(variable);
          for (const reference of variable.references) {
            const node = reference.identifier;
            const parent = node.parent;
            if (parent.type === "MemberExpression" && parent.object === node && parent.computed && !reported.has(parent)) {
              reported.add(parent);
              context.report({ node: parent, message: effectMessage });
            }
            if (parent.type === "VariableDeclarator" && parent.init === node) {
              if (parent.id.type === "ObjectPattern") {
                for (const property of parent.id.properties) {
                  if (property.type === "Property" && property.computed) context.report({ node: property, message: effectMessage });
                }
              }
              // An alias carries the same restriction: const R = React; R["useEffect"].
              if (parent.id.type === "Identifier") {
                for (const alias of context.sourceCode.getDeclaredVariables(parent)) visit(alias, seen);
              }
            }
          }
        };
        return {
          "Program:exit"(program) {
            const scopes = [context.sourceCode.getScope(program)];
            while (scopes.length > 0) {
              const scope = scopes.pop();
              scopes.push(...scope.childScopes);
              for (const variable of scope.variables) {
                if (isReactModule(variable)) visit(variable, new Set());
              }
            }
          },
        };
      },
    },
    // S-03: the global `console` may only appear as the object of a direct,
    // non-computed member access (`console.x`), which no-console then limits
    // to `log`. Destructuring it (`const { error } = console`), passing it on,
    // aliasing it, or reaching it as a property (`globalThis.console`,
    // `window["console"]`) fails. One exception: node:test's
    // `context.mock.method(console, "log", ...)`, which silences console.log
    // in tests and cannot reach any other method.
    "console-direct-only": {
      meta: { type: "problem", schema: [] },
      create(context) {
        const propertyName = (node) => !node.computed && node.property.type === "Identifier" ? node.property.name
          : node.property.type === "Literal" ? node.property.value
          : node.property.type === "TemplateLiteral" && node.property.expressions.length === 0 ? node.property.quasis[0].value.cooked
          : undefined;
        return {
          MemberExpression(node) {
            if (propertyName(node) === "console") context.report({ node, message: consoleMessage });
          },
          "Program:exit"(program) {
            const global = context.sourceCode.getScope(program);
            for (const reference of global.through) {
              if (reference.identifier.name !== "console") continue;
              const node = reference.identifier;
              const parent = node.parent;
              if (parent.type === "MemberExpression" && parent.object === node && !parent.computed) continue;
              const mocksLog = parent.type === "CallExpression" && parent.arguments[0] === node
                && parent.arguments[1]?.type === "Literal" && parent.arguments[1].value === "log"
                && parent.callee.type === "MemberExpression" && !parent.callee.computed && parent.callee.property.name === "method"
                && parent.callee.object.type === "MemberExpression" && !parent.callee.object.computed && parent.callee.object.property.name === "mock";
              if (mocksLog) continue;
              context.report({ node, message: consoleMessage });
            }
          },
        };
      },
    },
  },
};

export default [
  {
    ignores: ["**/node_modules/", "**/.next/", "**/dist/", "**/storybook-static/", "**/next-env.d.ts", "baseline/", "golden/"],
  },
  {
    files: ["services/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "tools/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    languageOptions: { parser: tseslint.parser, sourceType: "module" },
    // Inline configuration comments (eslint-disable, eslint-disable-next-line,
    // /* eslint rule: off */) would switch the gate off for a file or a line.
    // They are ignored, and ESLint warns about each one, which --max-warnings 0
    // turns into a failure.
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    plugins: { gate },
    rules: {
      "no-restricted-imports": ["error", { paths: [{ name: "react", importNames: effectHooks, message: effectMessage }] }],
      "no-restricted-syntax": ["error",
        // Any identifier spelled like an effect hook: React.useEffect, aliased
        // imports, destructuring from React or require("react").
        { selector: `Identifier[name=/^(${effectHooks.join("|")})$/]`, message: effectMessage },
        // A string key spelled like one: x["useEffect"], { "useEffect": run } = React.
        { selector: `MemberExpression[computed=true] > Literal.property[value=/^(${effectHooks.join("|")})$/]`, message: effectMessage },
        { selector: `Property > Literal.key[value=/^(${effectHooks.join("|")})$/]`, message: effectMessage },
      ],
      "gate/react-computed-access": "error",
      // S-03: all diagnostics go through console.log.
      "no-console": ["error", { allow: ["log"] }],
      "gate/console-direct-only": "error",
    },
  },
];
