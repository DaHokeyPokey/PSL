import { onTestFinished, vi } from "vitest";

// Counts show in the viewer's locale (#686), which Intl reads from the runtime; this pins it for one test.
export function switchLocale(locale: string): void {
  const NumberFormat = Intl.NumberFormat;
  const spy = vi
    .spyOn(Intl, "NumberFormat")
    .mockImplementation(function (_locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      return new NumberFormat(locale, options);
    });
  onTestFinished(() => {
    spy.mockRestore();
  });
}
