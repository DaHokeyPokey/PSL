import type { components } from "./generated/openapi";

const DEFAULT_ERROR_MESSAGE = "The request could not be completed. Please try again.";
const DEFAULT_API_BASE_PATH = "/api/v1";

// The auth session context's answer to a 401 (#589). It is asked as each request starts and returns what
// ends that request's session, so a late 401 from a session that has since ended leaves a new one alone.
let onUnauthenticated: (() => () => void) | null = null;

export function setUnauthenticatedHandler(handler: (() => () => void) | null): void {
  onUnauthenticated = handler;
}

// The auth session context's check of who is signed in, asked as every write (any method but GET and HEAD) starts: a
// promise to wait for before it is sent, which rejects to refuse it, or nothing when it may go at once (#941).
let beforeWrite: (() => Promise<void> | undefined) | null = null;

export function setWriteGate(gate: (() => Promise<void> | undefined) | null): void {
  beforeWrite = gate;
}

export type ApiErrorKind =
  | "authentication"
  | "authorization"
  | "validation"
  | "network"
  | "timeout"
  | "server"
  | "structured"
  | "unknown";

export type ApiErrorResponse = components["schemas"]["ApiErrorResponse"];
export type ApiErrorDetail = ApiErrorResponse["error"];

type JsonBody = Record<string, unknown> | unknown[] | string | number | boolean | null;

export interface ApiFetchOptions extends Omit<RequestInit, "body" | "credentials" | "headers"> {
  body?: Blob | JsonBody | FormData;
  headers?: Record<string, string>;
}

export class ApiClientError extends Error {
  readonly body: unknown;
  readonly code: string | null;
  readonly error: ApiErrorDetail | null;
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  readonly userMessage: string;

  constructor(status: number | null, body: unknown, kind?: ApiErrorKind) {
    const error = readApiError(body);
    const code = error?.code ?? readStringField(body, "code");
    const normalizedKind = kind ?? classifyApiError(status, code, error);
    const userMessage = safeErrorMessage(status, code, error, normalizedKind);

    super(userMessage);
    this.name = "ApiClientError";
    this.body = body;
    this.code = code;
    this.error = error;
    this.kind = normalizedKind;
    this.status = status;
    this.userMessage = userMessage;
  }

  static fromTransport(error: unknown, status: number | null = null): ApiClientError {
    const kind = isAbortError(error) ? "timeout" : isNetworkError(error) ? "network" : "unknown";
    return new ApiClientError(status, null, kind);
  }
}

export async function apiFetch<TResponse>(
  path: string,
  options: ApiFetchOptions = {}
): Promise<TResponse> {
  const response = await sendApiRequest(path, options);

  try {
    return (await readResponseBody(response)) as TResponse;
  } catch (error) {
    throw ApiClientError.fromTransport(error, response.status);
  }
}

// A file the server sends as an attachment (#274), with the name it gave the file.
export interface ApiDownload {
  blob: Blob;
  filename: string;
}

export async function apiDownload(path: string, options: ApiFetchOptions = {}): Promise<ApiDownload> {
  const response = await sendApiRequest(path, options);

  try {
    return { blob: await response.blob(), filename: readAttachmentFilename(response) };
  } catch (error) {
    throw ApiClientError.fromTransport(error, response.status);
  }
}

// Sends the request; a response that is not ok becomes an ApiClientError with its error body.
async function sendApiRequest(path: string, options: ApiFetchOptions): Promise<Response> {
  const method = (options.method ?? "GET").toUpperCase();
  // Awaited only when there is something to wait for, so a write goes out as soon as before.
  const writeAllowed = method !== "GET" && method !== "HEAD" ? beforeWrite?.() : undefined;
  if (writeAllowed) {
    await writeAllowed;
  }
  const headers = buildHeaders(options);
  const url = buildApiUrl(path);
  const request: RequestInit = {
    ...options,
    body: serializeBody(options.body),
    credentials: "include",
    headers
  };
  const endSession = onUnauthenticated?.();
  let response: Response;

  try {
    response = await fetch(url, request);
  } catch (error) {
    throw ApiClientError.fromTransport(error);
  }

  if (!response.ok) {
    let body: unknown;
    try {
      body = await readResponseBody(response);
    } catch (error) {
      // An unreadable 401 has no code to show a wrong password, so it is a session that ended.
      if (response.status === 401) {
        endSession?.();
      }
      throw ApiClientError.fromTransport(error, response.status);
    }
    const error = new ApiClientError(response.status, body);
    // A wrong password (invalid_credentials) is a form error, not a session that ended.
    if (error.status === 401 && error.code !== "invalid_credentials") {
      endSession?.();
    }
    throw error;
  }

  return response;
}

// The server builds export filenames from safe characters only, so the quoted form is all it sends.
function readAttachmentFilename(response: Response): string {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  return /filename="([^"]+)"/.exec(disposition)?.[1] ?? "export";
}

function buildApiUrl(path: string): string {
  const baseUrl = readApiBasePath();

  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function readApiBasePath(): string {
  const configuredBasePath = import.meta.env.VITE_API_BASE_URL?.trim();

  if (!configuredBasePath) {
    return DEFAULT_API_BASE_PATH;
  }

  if (!configuredBasePath.startsWith("/") || configuredBasePath.startsWith("//")) {
    throw new Error("VITE_API_BASE_URL must be a same-origin path.");
  }

  return configuredBasePath;
}

function buildHeaders(options: ApiFetchOptions): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...options.headers
  };

  if (
    options.body !== undefined &&
    !(options.body instanceof FormData) &&
    !(options.body instanceof Blob)
  ) {
    headers["Content-Type"] = "application/json";
  }

  return headers;
}

function serializeBody(body: ApiFetchOptions["body"]): BodyInit | null | undefined {
  if (body === undefined || body instanceof Blob || body instanceof FormData) {
    return body;
  }

  return JSON.stringify(body);
}

async function readResponseBody(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return undefined;
  }

  const contentType = response.headers.get("Content-Type") ?? "";

  if (contentType.includes("application/json")) {
    return response.json();
  }

  return undefined;
}

function safeErrorMessage(
  status: number | null,
  code: string | null,
  error: ApiErrorDetail | null,
  kind: ApiErrorKind
): string {
  if (code === "invalid_credentials") {
    return "Invalid email/username or password.";
  }

  if (code === "validation_error") {
    return "Check the highlighted fields and try again.";
  }

  if (code === "account_disabled") {
    return "This account cannot access PSL.";
  }

  if (code === "email_verification_required") {
    return "Verify your email to continue.";
  }

  if (status === 401) {
    return "Please sign in to continue.";
  }

  if (status === 403) {
    return "You do not have access to that PSL area.";
  }

  if (kind === "structured" && error?.message.trim()) {
    return error.message;
  }

  return DEFAULT_ERROR_MESSAGE;
}

function classifyApiError(
  status: number | null,
  code: string | null,
  error: ApiErrorDetail | null
): ApiErrorKind {
  if (status === 401 || code === "invalid_credentials") {
    return "authentication";
  }

  if (status === 403) {
    return "authorization";
  }

  // Only request validation is generic; other 422s are rule refusals with messages written for people.
  if (code === "validation_error") {
    return "validation";
  }

  if (status !== null && status >= 500) {
    return "server";
  }

  if (error) {
    return "structured";
  }

  return "unknown";
}

function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError || (isRecord(error) && error.name === "TypeError");
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === "AbortError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readApiError(value: unknown): ApiErrorDetail | null {
  if (!isRecord(value) || !isRecord(value.error)) {
    return null;
  }

  if (typeof value.error.code !== "string" || typeof value.error.message !== "string") {
    return null;
  }

  return value.error as ApiErrorDetail;
}

function readStringField(value: unknown, field: string): string | null {
  if (!isRecord(value)) {
    return null;
  }

  const fieldValue = value[field];
  if (typeof fieldValue === "string") {
    return fieldValue;
  }

  const nestedError = value.error;
  if (!isRecord(nestedError)) {
    return null;
  }

  const nestedFieldValue = nestedError[field];
  return typeof nestedFieldValue === "string" ? nestedFieldValue : null;
}
