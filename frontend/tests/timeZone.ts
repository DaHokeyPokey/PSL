import { onTestFinished } from "vitest";

// vite.config.ts pins the browser zone to New York; this moves it for the rest of one test.
export function switchTimeZone(zone: string): void {
  const original = process.env.TZ;
  process.env.TZ = zone;
  onTestFinished(() => {
    process.env.TZ = original;
  });
}
