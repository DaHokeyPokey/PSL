import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// Uses the real frontend/eslint.config.js; file paths are virtual, so nothing is read from or written to src/.
const eslint = new ESLint();

async function clockReadMessages(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages
    .filter((message) => message.ruleId === "no-restricted-syntax")
    .map((message) => message.message);
}

describe("browser clock lint rule", () => {
  it("flags Date.now() and an argument-less new Date() in src/", async () => {
    const messages = await clockReadMessages(
      "export const startedAt = Date.now();\nexport const today = new Date();\n",
      "src/features/example/ClockExample.tsx"
    );

    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("appNow()");
  });

  it("allows explicit dates in src/ and the clock reads inside sandboxClock.ts", async () => {
    expect(
      await clockReadMessages('export const start = new Date("2026-06-03T00:00:00Z");\n', "src/features/example/ClockExample.ts")
    ).toEqual([]);
    expect(await clockReadMessages("export const now = Date.now();\n", "src/app/sandboxClock.ts")).toEqual([]);
  });
});
