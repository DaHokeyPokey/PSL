import http from "k6/http";
import { check } from "k6";

const PROFILE = (__ENV.K6_PROFILE || "smoke").toLowerCase();
const WORKFLOW = (__ENV.K6_WORKFLOW || "mixed").toLowerCase();
const BASE_URL = (__ENV.K6_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
const API_PREFIX = (__ENV.K6_API_PREFIX || "/api/v1").replace(/\/+$/, "");
const COOKIE_NAME = __ENV.K6_SESSION_COOKIE_NAME || "psl_session";
const EXPECTED_MEMBER_USER_ID = __ENV.K6_EXPECTED_MEMBER_USER_ID || "";
const PROFILE_DECK_ID = __ENV.K6_PROFILE_DECK_ID || "";
const RESULT_MATCH_ID = __ENV.K6_RESULT_MATCH_ID || "";
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

function assertSafeTarget() {
  const match = BASE_URL.match(/^https?:\/\/(\[[^\]]+\]|[^/:]+)(?::\d+)?(?:\/|$)/i);
  const host = match ? match[1].toLowerCase() : "";
  if (LOCAL_HOSTS.indexOf(host) === -1) {
    throw new Error("Refusing non-local K6 target. Use throwaway localhost only.");
  }
}

function thresholds(profile) {
  if (profile === "smoke") {
    return {
      http_req_failed: ["rate<0.01"],
      http_req_duration: ["p(95)<1000", "p(99)<2000"],
      checks: ["rate>0.99"],
    };
  }
  if (profile === "load") {
    return {
      http_req_failed: ["rate<0.02"],
      http_req_duration: ["p(95)<1500", "p(99)<3000"],
      checks: ["rate>0.98"],
    };
  }
  if (profile === "stress") {
    return {
      http_req_failed: ["rate<0.05"],
      http_req_duration: ["p(95)<3000", "p(99)<5000"],
      checks: ["rate>0.95"],
    };
  }
  throw new Error(`Unknown K6_PROFILE: ${profile}`);
}

if (["read", "write", "mixed"].indexOf(WORKFLOW) === -1) {
  throw new Error(`Unknown K6_WORKFLOW: ${WORKFLOW}`);
}
assertSafeTarget();

export const options =
  PROFILE === "smoke"
    ? {
        vus: 1,
        iterations: 1,
        thresholds: thresholds(PROFILE),
      }
    : {
        scenarios: {
          api: {
            executor: "ramping-vus",
            startVUs: 1,
            stages:
              PROFILE === "load"
                ? [
                    { duration: "10s", target: 5 },
                    { duration: "30s", target: 5 },
                    { duration: "10s", target: 0 },
                  ]
                : [
                    { duration: "15s", target: 10 },
                    { duration: "45s", target: 20 },
                    { duration: "15s", target: 0 },
                  ],
            gracefulRampDown: "5s",
          },
        },
        thresholds: thresholds(PROFILE),
      };

function endpoint(path) {
  return `${BASE_URL}${API_PREFIX}${path}`;
}

function requestJar(cookie) {
  const jar = http.cookieJar();
  jar.set(BASE_URL, COOKIE_NAME, cookie);
  return jar;
}

function params(cookie, workflow) {
  return {
    headers: {},
    jar: requestJar(cookie),
    tags: { workflow },
  };
}

function jsonParams(cookie, workflow) {
  const requestParams = params(cookie, workflow);
  requestParams.headers["Content-Type"] = "application/json";
  requestParams.headers.Origin = BASE_URL;
  return requestParams;
}

function get(path, cookie, workflow) {
  return http.get(endpoint(path), params(cookie, workflow));
}

function put(path, payload, cookie, workflow) {
  return http.put(endpoint(path), JSON.stringify(payload), jsonParams(cookie, workflow));
}

function checkResponse(response, label) {
  return check(response, {
    [`${label} status`]: (result) => result.status >= 200 && result.status < 300,
  });
}

function jsonResponse(response, label) {
  if (!checkResponse(response, label)) {
    throw new Error(`${label} failed with status ${response.status}`);
  }
  return response.json();
}

function login(identifier, password, label) {
  const response = http.post(
    endpoint("/auth/login"),
    JSON.stringify({ identifier, password }),
    {
      headers: { "Content-Type": "application/json", Origin: BASE_URL },
      jar: http.cookieJar(),
      tags: { workflow: "auth_login" },
    },
  );
  const setCookie = response.headers["Set-Cookie"] || response.headers["set-cookie"] || "";
  const cookies = response.cookies[COOKIE_NAME] || [];
  const cookie = cookies.length > 0 ? cookies[0].value : "";
  check(response, {
    [`${label} status`]: (result) => result.status === 200,
    [`${label} session cookie`]: () => cookie.length > 0,
    [`${label} HttpOnly`]: () => setCookie.toLowerCase().indexOf("httponly") >= 0,
    [`${label} SameSite=Lax`]: () => setCookie.toLowerCase().indexOf("samesite=lax") >= 0,
  });
  if (response.status !== 200 || cookie.length === 0) {
    throw new Error(`${label} failed with status ${response.status}`);
  }

  const body = response.json();
  if (!body.user || !body.user.id) {
    throw new Error(`${label} returned no user identity`);
  }
  return { cookie, userId: body.user.id };
}

function setupPassword() {
  const password = __ENV.K6_PASSWORD || "";
  if (password.length === 0) {
    throw new Error("K6_PASSWORD is required and must stay outside committed files");
  }
  return password;
}

export function setup() {
  const password = setupPassword();
  const member = login(__ENV.K6_USERNAME || "psl_member_01", password, "member login");
  if (EXPECTED_MEMBER_USER_ID && member.userId !== EXPECTED_MEMBER_USER_ID) {
    throw new Error(
      `K6 member identity mismatch; expected ${EXPECTED_MEMBER_USER_ID}, got ${member.userId}`,
    );
  }
  const commissioner = login(
    __ENV.K6_COMMISSIONER_USERNAME || "psl_commissioner",
    __ENV.K6_COMMISSIONER_PASSWORD || password,
    "commissioner login",
  );

  const dashboard = jsonResponse(
    get("/seasons/commissioner/dashboard", commissioner.cookie, "commissioner_dashboard"),
    "commissioner dashboard",
  );
  if (!dashboard.season || !dashboard.season.id) {
    throw new Error("Commissioner dashboard returned no fixture season");
  }
  const seasonId = dashboard.season.id;

  const cardSearch = jsonResponse(
    get(
      `/seasons/${seasonId}/selected-set/cards?q=PSL%20K6&limit=3&offset=0`,
      member.cookie,
      "selected_set_search",
    ),
    "selected-set card search",
  );
  if (!cardSearch.items || cardSearch.items.length === 0) {
    throw new Error("Selected-set search returned no K6 fixture card");
  }
  const cardPrintingId = cardSearch.items[0].id;

  const memberSession = jsonResponse(
    get("/auth/me", member.cookie, "member session lookup"),
    "member session lookup",
  );
  if (!memberSession.user || memberSession.user.id !== member.userId) {
    throw new Error("K6 member session cookie does not resolve to login user");
  }

  const deckList = jsonResponse(
    get("/profile/me/decks", member.cookie, "deck_list"),
    "profile deck list",
  );
  const decks = Array.isArray(deckList.decks) ? deckList.decks : [];
  let deck = PROFILE_DECK_ID
    ? decks.find((item) => item.id === PROFILE_DECK_ID)
    : undefined;
  deck = deck || decks.find((item) => item.name === "PSL K6 Deck");
  if (!deck && PROFILE_DECK_ID) {
    const deckDetail = jsonResponse(
      get(`/profile/me/decks/${PROFILE_DECK_ID}`, member.cookie, "profile_deck_detail"),
      "profile deck fixture",
    );
    deck = deckDetail.deck;
  }
  if (!deck) {
    const returnedNames = decks.map((item) => item.name || "<unnamed>").join(", ") || "<none>";
    throw new Error(`Profile deck fixture missing; returned decks: ${returnedNames}`);
  }

  const schedule = jsonResponse(
    get(`/seasons/${seasonId}/schedule?view=published`, commissioner.cookie, "schedule_read"),
    "published schedule",
  );
  const matches = schedule.schedule && schedule.schedule.matches ? schedule.schedule.matches : [];
  const operationMatch = matches.find(
    (match) => !match.is_bye && match.player_one && match.player_two,
  );
  const resultMatch = matches.find(
    (match) =>
      !match.is_bye &&
      match.result_summary &&
      match.result_summary.status === "confirmed" &&
      (!RESULT_MATCH_ID || match.id === RESULT_MATCH_ID),
  );
  if (!operationMatch || !resultMatch) {
    throw new Error("Schedule fixture lacks playable and completed matches");
  }

  return {
    memberCookie: member.cookie,
    commissionerCookie: commissioner.cookie,
    memberUserId: member.userId,
    seasonId,
    cardPrintingId,
    profileDeckId: deck.id,
    resultMatchId: resultMatch.id,
    operationMatchId: operationMatch.id,
    operationMatchIsMainTable: operationMatch.is_main_table,
  };
}

function runReadProfile(data) {
  checkResponse(get("/auth/me", data.memberCookie, "session_lookup"), "session lookup");
  checkResponse(
    get("/seasons/commissioner/upcoming?limit=10&offset=0", data.commissionerCookie, "season_list"),
    "season list",
  );
  checkResponse(get(`/seasons/${data.seasonId}`, data.memberCookie, "season_detail"), "season detail");
  checkResponse(
    get(`/seasons/${data.seasonId}/standings`, data.memberCookie, "standings_read"),
    "standings",
  );
  jsonResponse(
    get(
      `/seasons/${data.seasonId}/matches/${data.resultMatchId}/result`,
      data.commissionerCookie,
      "results_read",
    ),
    "match result",
  );
  checkResponse(
    get("/cards/search?q=PSL%20K6&limit=3&offset=0", data.memberCookie, "card_search"),
    "card search",
  );
  checkResponse(
    get(
      `/seasons/${data.seasonId}/selected-set/cards?q=PSL%20K6&limit=3&offset=0`,
      data.memberCookie,
      "selected_set_search",
    ),
    "selected-set search",
  );
  checkResponse(
    get(
      `/seasons/${data.seasonId}/card-pools/${data.memberUserId}?limit=25&offset=0`,
      data.memberCookie,
      "card_pool_read",
    ),
    "card pool read",
  );
  checkResponse(get("/profile/me/decks", data.memberCookie, "deck_list"), "profile deck list");
  checkResponse(
    get(`/profile/me/decks/${data.profileDeckId}`, data.memberCookie, "deck_load"),
    "profile deck load",
  );
  checkResponse(
    get("/seasons/commissioner/dashboard", data.commissionerCookie, "commissioner_dashboard"),
    "commissioner dashboard",
  );
}

function runWriteProfile(data) {
  const loadedDeck = get(
    `/profile/me/decks/${data.profileDeckId}`,
    data.memberCookie,
    "deck_load_before_save",
  );
  checkResponse(loadedDeck, "deck load before save");
  checkResponse(
    put(
      `/profile/me/decks/${data.profileDeckId}/cards`,
      {
        cards: [{ card_printing_id: data.cardPrintingId }],
        // The server refuses a different list sent without the deck's current version.
        version: loadedDeck.status === 200 ? loadedDeck.json("deck.version") : null,
      },
      data.memberCookie,
      "deck_save",
    ),
    "deck save",
  );
}

function runCommissionerOperation(data) {
  checkResponse(
    put(
      `/seasons/${data.seasonId}/schedule/matches/${data.operationMatchId}/main-table`,
      { is_main_table: data.operationMatchIsMainTable },
      data.commissionerCookie,
      "commissioner_operation",
    ),
    "commissioner operation",
  );
}

export default function (data) {
  if (PROFILE === "smoke") {
    runReadProfile(data);
    runWriteProfile(data);
    runCommissionerOperation(data);
    return;
  }
  if (WORKFLOW === "read") {
    runReadProfile(data);
    return;
  }
  if (WORKFLOW === "write") {
    runWriteProfile(data);
    return;
  }
  runReadProfile(data);
  runWriteProfile(data);
}
