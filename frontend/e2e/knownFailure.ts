// The last check of a spec that fails on today's code for the issue it names (#952; tests/knownFailure.ts is the
// Vitest twin). The check must throw the issue's own failure, which `today` matches; any other error fails the test as
// usual, as do the setup and every step before it. `stillToday`, where given, then checks the page still shows today's
// state, since the check's own message can't tell a stale view from a broken one. Once the check passes, the issue is
// fixed and its mark must go.
export async function knownFailure(
  issue: string,
  today: RegExp,
  check: () => Promise<unknown>,
  stillToday?: () => Promise<unknown>
): Promise<void> {
  try {
    await check();
  } catch (caught) {
    if (!today.test(caught instanceof Error ? caught.message : String(caught))) {
      throw caught;
    }
    await stillToday?.();
    return;
  }
  throw new Error(`fixed: remove the ${issue} mark`);
}
