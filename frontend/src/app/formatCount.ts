// Counts show in the viewer's locale, with its thousands separators: 120,278 (#686).
// Built per call, like the time formatters, so it follows the locale the runtime reports.
export function formatCount(count: number): string {
  return new Intl.NumberFormat().format(count);
}

// A count and its noun, agreeing in number: "1 point", "0 points", "80,781 cards" (#686).
export function countLabel(count: number, noun: string, plural = `${noun}s`): string {
  return `${formatCount(count)} ${count === 1 ? noun : plural}`;
}

const ORDINAL_SUFFIXES: Partial<Record<Intl.LDMLPluralRule, string>> = { few: "rd", one: "st", two: "nd" };

// 1st, 2nd, 3rd, 4th.
export function ordinal(value: number): string {
  return `${value}${ORDINAL_SUFFIXES[new Intl.PluralRules("en", { type: "ordinal" }).select(value)] ?? "th"}`;
}
