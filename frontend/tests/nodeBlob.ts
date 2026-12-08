import { Blob as NodeBlob } from "node:buffer";

// fetch's Blob depends on the Node version: Node 22 (CI's .nvmrc) returns Node's own Blob, later
// Node returns jsdom's. This gives a response whose blob() is Node's, so tests cover both.
export function withNodeBlob(response: Response, body: string): Response {
  const type = response.headers.get("Content-Type") ?? "";
  return Object.assign(response, { blob: async () => new NodeBlob([body], { type }) as unknown as Blob });
}
