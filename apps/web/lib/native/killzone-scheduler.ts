import type { NotificationPreferences } from "@/lib/notifications/preferences";
import type { CapacitorListenerHandle } from "./android-back-handler";
import { resolveNotificationDeepLink } from "./push-notifications";

export type KillzoneId = "london" | "ny" | "asian";

export interface KillzoneDefinition {
  id: KillzoneId;
  notificationId: number;
  name: string;
  nyHour: number;
  nyMinute: number;
  nyWindowLabel: string;
  title: string;
  body: string;
}

export const KILLZONE_DEFINITIONS: readonly KillzoneDefinition[] = [
  {
    id: "london",
    notificationId: 7101,
    name: "London Open Killzone",
    nyHour: 2,
    nyMinute: 0,
    nyWindowLabel: "02:00–05:00 NY",
    title: "London Open Killzone Starting",
    body: "High-liquidity London session window is open. Review H4/H1 bias and key levels in SmartPulse.",
  },
  {
    id: "ny",
    notificationId: 7102,
    name: "New York Open Killzone",
    nyHour: 7,
    nyMinute: 0,
    nyWindowLabel: "07:00–10:00 NY",
    title: "New York Open Killzone Starting",
    body: "New York overlap volatility window is active. Check setups and high-impact news in SmartPulse.",
  },
  {
    id: "asian",
    notificationId: 7103,
    name: "Asian Session Killzone",
    nyHour: 20,
    nyMinute: 0,
    nyWindowLabel: "20:00–00:00 NY",
    title: "Asian Session Killzone Starting",
    body: "Asian range formation has begun. Track JPY/AUD pairs and overnight liquidity levels.",
  },
] as const;

export const ALL_KILLZONE_NOTIFICATION_IDS = KILLZONE_DEFINITIONS.map(
  (z) => z.notificationId,
);

export interface ComputedKillzoneSchedule {
  id: KillzoneId;
  notificationId: number;
  name: string;
  nyWindowLabel: string;
  hour: number;
  minute: number;
  formattedLocalTime: string;
  timeZone: string;
  title: string;
  body: string;
}

export interface LocalNotificationPermissionStatus {
  display: "prompt" | "prompt-with-rationale" | "granted" | "denied";
}

export interface CapacitorLocalNotificationsPlugin {
  checkPermissions: () => Promise<LocalNotificationPermissionStatus>;
  requestPermissions: () => Promise<LocalNotificationPermissionStatus>;
  cancel: (options: { notifications: Array<{ id: number }> }) => Promise<void>;
  schedule: (options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      channelId?: string;
      extra?: Record<string, unknown>;
      schedule: {
        on: { hour: number; minute: number };
        repeats?: boolean;
        allowWhileIdle?: boolean;
      };
    }>;
  }) => Promise<unknown>;
  createChannel?: (channel: {
    id: string;
    name: string;
    description?: string;
    importance?: number;
    vibration?: boolean;
  }) => Promise<void>;
  addListener?: (
    eventName: "localNotificationActionPerformed",
    listenerFunc: (payload: unknown) => void,
  ) => Promise<CapacitorListenerHandle> | CapacitorListenerHandle;
}

export interface NativeLocalNotificationsWindowLike {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      LocalNotifications?: CapacitorLocalNotificationsPlugin;
    };
  };
  location: { assign: (url: string) => void };
}

function getDateTimeParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const rawHour = get("hour");

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: get("minute"),
  };
}

function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  sourceTimeZone: string,
): Date {
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let estimateMs = targetAsUtcMs;

  // Two passes resolve exact offset even across DST transition boundaries.
  for (let pass = 0; pass < 2; pass++) {
    const rendered = getDateTimeParts(new Date(estimateMs), sourceTimeZone);
    const renderedAsUtcMs = Date.UTC(
      rendered.year,
      rendered.month - 1,
      rendered.day,
      rendered.hour,
      rendered.minute,
      0,
      0,
    );
    const diffMs = targetAsUtcMs - renderedAsUtcMs;
    if (diffMs === 0) break;
    estimateMs += diffMs;
  }

  return new Date(estimateMs);
}

function safeTimeZone(timeZone: string | null | undefined): string {
  const candidate = timeZone?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format();
    return candidate;
  } catch {
    return "UTC";
  }
}

/**
 * Converts a canonical America/New_York ICT Killzone open time into the user's
 * saved IANA timezone (DST-aware, zero external dependencies).
 */
export function computeKillzoneLocalTime(
  zone: KillzoneDefinition,
  userTimeZone: string | null | undefined,
  referenceDate: Date = new Date(),
): ComputedKillzoneSchedule {
  const tz = safeTimeZone(userTimeZone);
  const nyToday = getDateTimeParts(referenceDate, "America/New_York");
  const utcInstant = zonedWallTimeToUtc(
    nyToday.year,
    nyToday.month,
    nyToday.day,
    zone.nyHour,
    zone.nyMinute,
    "America/New_York",
  );
  const localParts = getDateTimeParts(utcInstant, tz);

  const hh = String(localParts.hour).padStart(2, "0");
  const mm = String(localParts.minute).padStart(2, "0");

  return {
    id: zone.id,
    notificationId: zone.notificationId,
    name: zone.name,
    nyWindowLabel: zone.nyWindowLabel,
    hour: localParts.hour,
    minute: localParts.minute,
    formattedLocalTime: `${hh}:${mm}`,
    timeZone: tz,
    title: zone.title,
    body: zone.body,
  };
}

export function computeAllKillzoneSchedules(
  userTimeZone: string | null | undefined,
  referenceDate: Date = new Date(),
): ComputedKillzoneSchedule[] {
  return KILLZONE_DEFINITIONS.map((zone) =>
    computeKillzoneLocalTime(zone, userTimeZone, referenceDate),
  );
}

/**
 * Synchronizes recurring offline ICT Killzone local notifications on Capacitor
 * Android. Fires reliably even when the phone is completely offline.
 */
export async function syncOfflineKillzoneAlerts(
  win: NativeLocalNotificationsWindowLike | undefined,
  prefs: Pick<
    NotificationPreferences,
    "killzone_alerts_enabled" | "london_killzone" | "ny_killzone" | "asian_killzone"
  >,
  userTimeZone: string | null | undefined,
  referenceDate: Date = new Date(),
): Promise<{ scheduled: number; native: boolean }> {
  const localPlugin = win?.Capacitor?.Plugins?.LocalNotifications;
  if (!win?.Capacitor?.isNativePlatform?.() || !localPlugin) {
    return { scheduled: 0, native: false };
  }

  // Always cancel prior SmartPulse killzone reminders first to avoid duplicates
  try {
    await localPlugin.cancel({
      notifications: ALL_KILLZONE_NOTIFICATION_IDS.map((id) => ({ id })),
    });
  } catch {
    // Ignore cancel errors if none were scheduled yet
  }

  if (!prefs.killzone_alerts_enabled) {
    return { scheduled: 0, native: true };
  }

  let permission = await localPlugin.checkPermissions();
  if (
    permission.display === "prompt" ||
    permission.display === "prompt-with-rationale"
  ) {
    permission = await localPlugin.requestPermissions();
  }

  if (permission.display !== "granted") {
    return { scheduled: 0, native: true };
  }

  await localPlugin.createChannel?.({
    id: "smartpulse_killzones",
    name: "ICT Killzone Reminders",
    description: "Offline recurring London, New York, and Asian killzone alerts",
    importance: 4,
    vibration: true,
  });

  const enabledMap: Record<KillzoneId, boolean> = {
    london: prefs.london_killzone,
    ny: prefs.ny_killzone,
    asian: prefs.asian_killzone,
  };

  const schedules = computeAllKillzoneSchedules(
    userTimeZone,
    referenceDate,
  ).filter((item) => enabledMap[item.id]);

  if (schedules.length === 0) {
    return { scheduled: 0, native: true };
  }

  await localPlugin.schedule({
    notifications: schedules.map((item) => ({
      id: item.notificationId,
      title: item.title,
      body: `${item.body} (${item.formattedLocalTime} ${item.timeZone})`,
      channelId: "smartpulse_killzones",
      extra: {
        type: "killzone",
        killzone: item.id,
        url: "/intelligence",
      },
      schedule: {
        on: {
          hour: item.hour,
          minute: item.minute,
        },
        repeats: true,
        allowWhileIdle: true,
      },
    })),
  });

  return { scheduled: schedules.length, native: true };
}

export function attachLocalNotificationTapHandler(
  win: NativeLocalNotificationsWindowLike | undefined,
  onNavigate?: (path: string) => void,
): () => void {
  const localPlugin = win?.Capacitor?.Plugins?.LocalNotifications;
  if (!win?.Capacitor?.isNativePlatform?.() || !localPlugin?.addListener) {
    return () => {};
  }

  let disposed = false;
  let handle: CapacitorListenerHandle | null = null;

  const result = localPlugin.addListener(
    "localNotificationActionPerformed",
    (raw) => {
      if (disposed) return;
      const extra = (
        raw as { notification?: { extra?: Record<string, unknown> } } | undefined
      )?.notification?.extra;
      const target = resolveNotificationDeepLink(extra);
      if (!target) return;

      if (onNavigate) {
        onNavigate(target);
      } else {
        win.location.assign(target);
      }
    },
  );

  if (result && "then" in result) {
    void result.then((resolved) => {
      if (disposed) void resolved.remove();
      else handle = resolved;
    });
  } else if (result) {
    handle = result;
  }

  return () => {
    disposed = true;
    if (handle) {
      void handle.remove();
      handle = null;
    }
  };
}
