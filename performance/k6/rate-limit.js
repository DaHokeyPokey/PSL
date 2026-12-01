import http from "k6/http";
import { check } from "k6";
import { Counter, Trend } from "k6/metrics";

// Focused multi-worker authentication rate-limit burst (Issue #70).
//
// Fire one concurrent burst from a single logical client at one auth scope and
// assert that the shared PostgreSQL fixed window allows exactly the configured
// threshold across every Uvicorn worker, throttles the remainder with 429, and
// never fails open or returns 5xx. Run it against a loopback backend started with
// several workers, a shared PSL_AUTH_RATE_LIMIT_KEY, and a fresh window; see
// performance/k6/README.md.

const BASE_URL = (__ENV.K6_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
const API_PREFIX = (__ENV.K6_API_PREFIX || "/api/v1").replace(/\/+$/, "");
const MAX_ATTEMPTS = Number(__ENV.K6_RATE_LIMIT_MAX_ATTEMPTS || 5);
const WORKERS = Number(__ENV.K6_RATE_LIMIT_WORKERS || 4);
const BURST = Number(__ENV.K6_RATE_LIMIT_BURST || MAX_ATTEMPTS * WORKERS * 2);
const SCOPE = (__ENV.K6_RATE_LIMIT_SCOPE || "login").toLowerCase();
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];
// The backend's fixed per-account sign-in cap (LOGIN_IDENTIFIER_RATE_LIMIT_MAX_ATTEMPTS in
// backend/app/modules/auth/dependencies.py, #338). The login probe reuses one identifier, so
// at or above it the burst would measure that cap instead of the per-address limit.
const LOGIN_IDENTIFIER_CAP = 10;

const SCOPES = {
  login: {
    path: "/auth/login",
    payload: {
      identifier: "k6-rate-limit-probe",
      password: "k6-rate-limit-probe-credential-never-valid",
    },
    reachedStatus: 401,
  },
  "password-reset": {
    path: "/auth/password-reset/request",
    payload: { email: "k6-rate-limit-probe@example.test" },
    reachedStatus: 202,
  },
};

function assertSafeTarget() {
  const match = BASE_URL.match(/^https?:\/\/(\[[^\]]+\]|[^/:]+)(?::\d+)?(?:\/|$)/i);
  const host = match ? match[1].toLowerCase() : "";
  if (LOCAL_HOSTS.indexOf(host) === -1) {
    throw new Error("Refusing non-local K6 target. Use throwaway localhost only.");
  }
}

if (!SCOPES[SCOPE]) {
  throw new Error(`Unknown K6_RATE_LIMIT_SCOPE: ${SCOPE}`);
}
if (!Number.isInteger(MAX_ATTEMPTS) || MAX_ATTEMPTS < 1) {
  throw new Error("K6_RATE_LIMIT_MAX_ATTEMPTS must be a positive integer");
}
if (SCOPE === "login" && MAX_ATTEMPTS >= LOGIN_IDENTIFIER_CAP) {
  throw new Error(
    `K6_RATE_LIMIT_MAX_ATTEMPTS must be below the fixed per-account sign-in cap of ${LOGIN_IDENTIFIER_CAP} for the login probe`,
  );
}
if (!Number.isInteger(BURST) || BURST <= MAX_ATTEMPTS) {
  throw new Error("K6_RATE_LIMIT_BURST must exceed K6_RATE_LIMIT_MAX_ATTEMPTS");
}
assertSafeTarget();

const scope = SCOPES[SCOPE];
const reachedAuth = new Counter("rate_limit_reached_auth");
const throttled = new Counter("rate_limit_throttled");
const unavailable = new Counter("rate_limit_unavailable");
const unexpected = new Counter("rate_limit_unexpected");
const wrongThrottleCode = new Counter("rate_limit_wrong_429_code");
const burstLatency = new Trend("rate_limit_request_duration", true);

// Expected pre-limit (401/202) and post-limit (429) responses are not failures.
http.setResponseCallback(http.expectedStatuses(scope.reachedStatus, 429));

export const options = {
  scenarios: {
    burst: {
      executor: "shared-iterations",
      vus: BURST,
      iterations: BURST,
      maxDuration: "60s",
    },
  },
  thresholds: {
    rate_limit_reached_auth: [`count==${MAX_ATTEMPTS}`],
    rate_limit_throttled: [`count==${BURST - MAX_ATTEMPTS}`],
    rate_limit_unavailable: ["count==0"],
    rate_limit_unexpected: ["count==0"],
    rate_limit_wrong_429_code: ["count==0"],
    http_req_failed: ["rate==0"],
    // Every check on every request must pass; a single wrong 429 body fails the run.
    checks: ["rate==1"],
  },
};

function apiUrl(path) {
  return `${BASE_URL}${API_PREFIX}${path}`;
}

export function setup() {
  const health = http.get(`${BASE_URL}/healthz`, {
    responseCallback: http.expectedStatuses(200),
  });
  if (health.status !== 200) {
    throw new Error(`Backend health check failed with status ${health.status}`);
  }
  return {};
}

export default function () {
  const response = http.post(apiUrl(scope.path), JSON.stringify(scope.payload), {
    headers: { "Content-Type": "application/json" },
    tags: { name: `rate-limit-${SCOPE}` },
  });
  burstLatency.add(response.timings.duration);

  let errorCode = "";
  try {
    const body = response.json();
    if (body && body.error && typeof body.error.code === "string") {
      errorCode = body.error.code;
    }
  } catch (_error) {
    errorCode = "";
  }

  if (response.status === scope.reachedStatus) {
    reachedAuth.add(1);
  } else if (response.status === 429) {
    throttled.add(1);
    if (errorCode !== "rate_limit_exceeded") {
      wrongThrottleCode.add(1);
    }
  } else if (response.status === 503) {
    unavailable.add(1);
  } else {
    unexpected.add(1);
  }

  check(response, {
    "response is pre-limit or 429": (r) => r.status === scope.reachedStatus || r.status === 429,
    "429 carries rate_limit_exceeded": (r) => r.status !== 429 || errorCode === "rate_limit_exceeded",
    "no 5xx": (r) => r.status < 500,
  });
}
