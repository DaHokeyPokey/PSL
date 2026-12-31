import { act } from "@testing-library/react";

// Fetch answers a test lets land in the order it picks (#951). A page that reloads (on a timer, on focus, on a switch)
// must keep the newer answer on screen when an older one lands last; a first create whose answer is lost must find
// the row its request saved. These answers make both happen. Real timers only: land() waits one task for the page.

export interface HeldAnswer {
  // The request the page sent.
  url: string;
  init: RequestInit | undefined;
  // The answer lands: `answer`, else the one the fetch set before would give. Waits until the page has read it.
  land: (answer?: Response) => Promise<void>;
  // The request reaches the fetch set before (the test's server, which may save a row), but its answer is lost: the
  // page sees the network fail, as when a connection drops after the server saved.
  lose: () => Promise<void>;
}

// From now on each request `holds` picks waits for land() or lose(); the others go to the fetch set before. The list
// fills as the page sends them.
export function holdAnswers(holds: (url: string, init?: RequestInit) => boolean): HeldAnswer[] {
  const held: HeldAnswer[] = [];
  const pageFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!holds(url, init)) {
      return pageFetch(input, init);
    }
    return new Promise<Response>((resolve, reject) => {
      held.push({
        init,
        land: (answer) =>
          act(async () => {
            const response = answer ?? (await pageFetch(input, init));
            const isRead = bodyRead(response);
            resolve(response);
            await isRead;
            await nextTask();
          }),
        lose: () =>
          act(async () => {
            await pageFetch(input, init);
            reject(new TypeError("Failed to fetch"));
            await nextTask();
          }),
        url
      });
    });
  }) as typeof fetch;
  return held;
}

// Resolves once the page reads a JSON answer's body; the API client reads no other kind.
function bodyRead(response: Response): Promise<void> {
  if (!(response.headers.get("Content-Type") ?? "").includes("application/json")) {
    return Promise.resolve();
  }
  return new Promise((isRead) => {
    const json = response.json.bind(response);
    response.json = async () => {
      try {
        return (await json()) as unknown;
      } finally {
        isRead();
      }
    };
  });
}

// The page goes on in the microtasks after its read; one task more lets it draw what follows.
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
