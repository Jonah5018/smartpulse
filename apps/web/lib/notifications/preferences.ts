import type { SupabaseClient } from "@supabase/supabase-js";

export interface NotificationPreferences {
  push_enabled: boolean;
  setup_alerts_enabled: boolean;
  killzone_alerts_enabled: boolean;
  london_killzone: boolean;
  ny_killzone: boolean;
  asian_killzone: boolean;
  high_impact_news_alerts: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  push_enabled: true,
  setup_alerts_enabled: true,
  killzone_alerts_enabled: false,
  london_killzone: true,
  ny_killzone: true,
  asian_killzone: false,
  high_impact_news_alerts: true,
  quiet_hours_start: null,
  quiet_hours_end: null,
};

const TIME_HHMM_PATTERN = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export function normalizeQuietHour(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return TIME_HHMM_PATTERN.test(trimmed) ? trimmed : null;
}

export function isValidQuietHourInput(value: string): boolean {
  const trimmed = value.trim();
  return trimmed === "" || TIME_HHMM_PATTERN.test(trimmed);
}

export function mergeNotificationPreferences(
  row: Partial<NotificationPreferences> | null | undefined,
): NotificationPreferences {
  if (!row) {
    return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  }

  return {
    push_enabled:
      typeof row.push_enabled === "boolean"
        ? row.push_enabled
        : DEFAULT_NOTIFICATION_PREFERENCES.push_enabled,
    setup_alerts_enabled:
      typeof row.setup_alerts_enabled === "boolean"
        ? row.setup_alerts_enabled
        : DEFAULT_NOTIFICATION_PREFERENCES.setup_alerts_enabled,
    killzone_alerts_enabled:
      typeof row.killzone_alerts_enabled === "boolean"
        ? row.killzone_alerts_enabled
        : DEFAULT_NOTIFICATION_PREFERENCES.killzone_alerts_enabled,
    london_killzone:
      typeof row.london_killzone === "boolean"
        ? row.london_killzone
        : DEFAULT_NOTIFICATION_PREFERENCES.london_killzone,
    ny_killzone:
      typeof row.ny_killzone === "boolean"
        ? row.ny_killzone
        : DEFAULT_NOTIFICATION_PREFERENCES.ny_killzone,
    asian_killzone:
      typeof row.asian_killzone === "boolean"
        ? row.asian_killzone
        : DEFAULT_NOTIFICATION_PREFERENCES.asian_killzone,
    high_impact_news_alerts:
      typeof row.high_impact_news_alerts === "boolean"
        ? row.high_impact_news_alerts
        : DEFAULT_NOTIFICATION_PREFERENCES.high_impact_news_alerts,
    quiet_hours_start: normalizeQuietHour(row.quiet_hours_start),
    quiet_hours_end: normalizeQuietHour(row.quiet_hours_end),
  };
}

export async function getUserNotificationPreferences(
  supabase: SupabaseClient,
  userId: string,
): Promise<NotificationPreferences> {
  const { data, error } = await supabase
    .from("notification_preferences")
    .select(
      "push_enabled, setup_alerts_enabled, killzone_alerts_enabled, london_killzone, ny_killzone, asian_killzone, high_impact_news_alerts, quiet_hours_start, quiet_hours_end",
    )
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    // Degrade cleanly to defaults if migration is not yet pushed
    return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  }

  return mergeNotificationPreferences(
    data as Partial<NotificationPreferences> | null,
  );
}

export async function getActiveDeviceCount(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ total: number; android: number; web: number }> {
  const { data, error } = await supabase
    .from("device_push_tokens")
    .select("platform")
    .eq("user_id", userId)
    .eq("is_active", true);

  if (error || !Array.isArray(data)) {
    return { total: 0, android: 0, web: 0 };
  }

  let android = 0;
  let web = 0;
  for (const row of data) {
    if (row.platform === "android") android++;
    else if (row.platform === "web") web++;
  }

  return { total: android + web, android, web };
}
