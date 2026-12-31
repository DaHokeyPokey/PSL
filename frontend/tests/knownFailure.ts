// The last check of a test that fails on today's code for the issue it names (#951). The check must throw, with
// the issue's own failure when `today` is given; setup and every check before it fail the test as usual. Once the
// check passes, the issue is fixed and its mark must go.
export async function knownFailure(issue: string, check: () => unknown, today?: RegExp): Promise<void> {
  try {
    await check();
  } catch (caught) {
    if (today && !today.test(caught instanceof Error ? caught.message : String(caught))) {
      throw caught;
    }
    return;
  }
  throw new Error(`fixed: remove the ${issue} mark`);
}
