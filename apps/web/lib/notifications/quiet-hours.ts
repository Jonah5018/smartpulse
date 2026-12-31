const HHMM_PATTERN = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

function parseMinutesOfDay(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(HHMM_PATTERN);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function getCurrentMinutesInTimeZone(timeZone: string, now: Date): number {
  let resolvedTimeZone = timeZone?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: resolvedTimeZone }).format(now);
  } catch {
    resolvedTimeZone = "UTC";
  }

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: resolvedTimeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const hourRaw = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minuteRaw = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  // Intl can return "24" for midnight in some locales
  const hour = hourRaw === 24 ? 0 : hourRaw;
  return hour * 60 + minuteRaw;
}

/**
 * Determines whether `now` falls inside a user's quiet-hours window in their
 * saved IANA timezone. Supports both same-day windows (e.g. 13:00-15:00) and
 * overnight windows crossing midnight (e.g. 22:00-06:00).
 */
export function isWithinQuietHours(
  quietHoursStart: string | null | undefined,
  quietHoursEnd: string | null | undefined,
  timeZone: string | null | undefined = "UTC",
  now: Date = new Date(),
): boolean {
  const startMinutes = parseMinutesOfDay(quietHoursStart);
  const endMinutes = parseMinutesOfDay(quietHoursEnd);

  if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) {
    return false;
  }

  const currentMinutes = getCurrentMinutesInTimeZone(timeZone || "UTC", now);

  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }

  // Overnight window (e.g. 22:00 -> 06:00)
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}
