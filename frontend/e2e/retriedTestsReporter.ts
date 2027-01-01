import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

// Names each test that passed only on a retry, so a flaky pass is seen; it fails nothing (AID-986).
export default class RetriedTestsReporter implements Reporter {
  private readonly retried: string[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.retry > 0 && result.status === "passed") {
      this.retried.push(`  ${test.titlePath().filter(Boolean).join(" › ")} (passed on retry ${result.retry})`);
    }
  }

  onEnd(): void {
    if (this.retried.length > 0) {
      console.log([`Passed only on a retry (${this.retried.length}):`, ...this.retried].join("\n"));
    }
  }
}
