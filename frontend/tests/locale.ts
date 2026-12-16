import { onTestFinished, vi } from "vitest";

// Counts show in the viewer's locale (#686), which Intl reads from the runtime; this pins the default for one test.
// A formatter given its own locale keeps it.
export function switchLocale(locale: string): void {
  const NumberFormat = Intl.NumberFormat;
  const spy = vi
    .spyOn(Intl, "NumberFormat")
    .mockImplementation(function (locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      return new NumberFormat(locales ?? locale, options);
    });
  onTestFinished(() => {
    spy.mockRestore();
  });
}
