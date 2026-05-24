const DEFAULT_ERROR_MESSAGE = "We could not load your session. Please try again.";

type JsonBody = Record<string, unknown> | unknown[] | string | number | boolean | null;

export interface ApiFetchOptions extends Omit<RequestInit, "body" | "credentials" | "headers"> {
  body?: JsonBody | FormData;
  headers?: Record<string, string>;
}

export class ApiClientError extends Error {
  readonly body: unknown;
  readonly code: string | null;
  readonly status: number;
  readonly userMessage: string;

  constructor(status: number, body: unknown) {
    super(DEFAULT_ERROR_MESSAGE);
    this.name = "ApiClientError";
    this.body = body;
    this.code = readStringField(body, "code");
    this.status = status;
    this.userMessage = safeErrorMessageForStatus(status);
  }
}

export async function apiFetch<TResponse>(
  path: string,
  options: ApiFetchOptions = {}
): Promise<TResponse> {
  const headers = buildHeaders(options);
  const response = await fetch(buildApiUrl(path), {
    ...options,
    body: serializeBody(options.body),
    credentials: "include",
    headers
  });
  const body = await readResponseBody(response);

  if (!response.ok) {
    throw new ApiClientError(response.status, body);
  }

  return body as TResponse;
}

function buildApiUrl(path: string): string {
  const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim();

  if (!baseUrl) {
    return path;
  }

  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

function buildHeaders(options: ApiFetchOptions): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...options.headers
  };

  if (options.body !== undefined && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  return headers;
}

function serializeBody(body: ApiFetchOptions["body"]): BodyInit | null | undefined {
  if (body === undefined || body instanceof FormData) {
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

function safeErrorMessageForStatus(status: number): string {
  if (status === 401) {
    return "Please sign in to continue.";
  }

  if (status === 403) {
    return "You do not have access to that PSL area.";
  }

  return DEFAULT_ERROR_MESSAGE;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: unknown, field: string): string | null {
  if (!isRecord(value)) {
    return null;
  }

  const fieldValue = value[field];
  return typeof fieldValue === "string" ? fieldValue : null;
}
