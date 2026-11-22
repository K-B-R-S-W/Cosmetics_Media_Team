import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

// Next 16 removes `next lint`. This replaces the generated config while keeping
// the previous behaviour:
//   * `next lint` only linted app/components/lib/pages/src, not tests/ or e2e/,
//     so the npm script now targets `src`.
//   * `next/core-web-vitals` already enables react/jsx-no-undef and
//     react-hooks/rules-of-hooks; no-undef and no-unused-vars come from the old
//     .eslintrc.json and are re-added here.
//
// eslint-config-next 16 bundles eslint-plugin-react-hooks 7.1.1; the Next 14
// baseline resolved the 5.0.0-canary build, which shipped only
// rules-of-hooks and exhaustive-deps. v7 adds set-state-in-effect, refs,
// immutability and purity. They flag ~24 pre-existing call sites (fetch-on-mount
// effects, a ref written during render, Date.now() in render). Fixing them is a
// behavioural refactor outside this upgrade's scope, so they are listed in
// run1-report/index.md and disabled here to preserve lint parity with 14.2.35.
export default [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "test-results/**",
      "playwright-report/**",
      ".auth/**",
    ],
  },
  ...nextCoreWebVitals,
  {
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "warn",
        { args: "after-used", argsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/purity": "off",
    },
  },
];
