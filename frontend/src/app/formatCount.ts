// Counts show in the viewer's locale, with its thousands separators: 120,278 (#686).
// Built per call, like the time formatters, so it follows the locale the runtime reports.
export function formatCount(count: number): string {
  return new Intl.NumberFormat().format(count);
}

// A count and its noun, agreeing in number: "1 point", "0 points", "80,781 cards" (#686).
export function countLabel(count: number, noun: string, plural = `${noun}s`): string {
  return `${formatCount(count)} ${count === 1 ? noun : plural}`;
}
