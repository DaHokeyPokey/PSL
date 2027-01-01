// The last check of a spec that fails on today's code for the issue it names (#952; tests/knownFailure.ts is the
// Vitest twin). The check must throw the issue's own failure, which `today` matches; any other error fails the test as
// usual, as do the setup and every step before it. Once the check passes, the issue is fixed and its mark must go.
export async function knownFailure(issue: string, today: RegExp, check: () => Promise<unknown>): Promise<void> {
  try {
    await check();
  } catch (caught) {
    if (!today.test(caught instanceof Error ? caught.message : String(caught))) {
      throw caught;
    }
    return;
  }
  throw new Error(`fixed: remove the ${issue} mark`);
}
