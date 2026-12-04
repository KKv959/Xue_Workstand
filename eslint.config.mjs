import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({
  baseDirectory: import.meta.dirname
});

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      ".dev-server/**",
      ".dev-sandbox/**",
      ".remote-server/**",
      ".code/**",
      ".claude/**",
      ".codex-artifacts/**",
      ".impeccable/**",
      ".playwright-cli/**",
      ".superpowers/**",
      ".vendor/**",
      "deliverables/**",
      "dist/**",
      "node_modules/**",
      "output/**",
      "outputs/**",
      "style-library/**",
      "tmp/**",
      "web-articles/**",
      "next-env.d.ts"
    ]
  },
  ...compat.extends("next/core-web-vitals", "next/typescript")
];

export default eslintConfig;
