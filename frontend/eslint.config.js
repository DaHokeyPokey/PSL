import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "coverage/**",
      ".vite/**",
      "test-results/**",
      "playwright-report/**"
    ]
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks
    },
    rules: {
      // TypeScript compiler owns name resolution; no-undef reports false positives for TS syntax.
      "no-undef": "off",
      // typescript-eslint's rule replaces core no-unused-vars for TypeScript.
      "no-unused-vars": "off",
      "no-duplicate-imports": "error",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error"
    }
  },
  {
    // The season sandbox shifts the app's clock, so app code reads the time through appNow().
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/app/sandboxClock.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: "Use appNow() from src/app/sandboxClock.ts so the sandbox clock applies."
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: "Use appDate() from src/app/sandboxClock.ts so the sandbox clock applies."
        }
      ]
    }
  },
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: {
        console: "readonly",
        process: "readonly",
        URL: "readonly"
      }
    }
  }
);
