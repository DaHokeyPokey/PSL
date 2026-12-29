import { formatLocalDate, formatMatchMoment, viewerWallClock } from "../../app/formatTime";
import { appDate } from "../../app/sandboxClock";

export type AdminTone = "ok" | "warn" | "bad";

export function formatStatusLabel(value: string): string {
  return value
    .split("_")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

export function formatModuleName(moduleName: string): string {
  // The audit module is the Website logs section (#686).
  return moduleName === "audit" ? "Website logs" : formatStatusLabel(moduleName);
}

// "Dec 11" in the viewer's time zone, with the year when it isn't this year; "Today, 6:28 PM" with withTimeToday.
export function formatAdminDay(value: string, withTimeToday = false): string {
  const day = viewerWallClock(value).slice(0, 10);
  if (!day) {
    return value;
  }
  const today = viewerWallClock(appDate().toISOString()).slice(0, 10);
  if (withTimeToday && day === today) {
    return `Today, ${formatMatchMoment(value, "time")}`;
  }
  return day.slice(0, 4) === today.slice(0, 4) ? formatMatchMoment(value, "date") : formatLocalDate(value);
}

// A health or run status as the mockup's dot: green when all is well, amber when degraded, red otherwise.
export function statusTone(status: string): AdminTone {
  if (status === "healthy" || status === "connected" || status === "succeeded") {
    return "ok";
  }
  return status === "degraded" || status === "running" ? "warn" : "bad";
}
