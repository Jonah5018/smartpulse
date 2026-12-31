"use server";
import { requireTrader } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { ProfileRepository } from "@/lib/profiles/profile-repository";
import {
  isValidQuietHourInput,
  normalizeQuietHour,
} from "@/lib/notifications/preferences";
import { revalidatePath } from "next/cache";
import type { FormState } from "@/lib/journal/entry-model";
import type { LearningMode } from "@/lib/profiles/profile-types";

export async function updateSettings(_previous: FormState, form: FormData): Promise<FormState> {
  const { user } = await requireTrader();
  const first_name = String(form.get("first_name") ?? "").trim();
  const last_name = String(form.get("last_name") ?? "").trim();
  const timezone = String(form.get("timezone") ?? "").trim();
  const learning_mode = String(form.get("learning_mode") ?? "");
  if (!first_name || !last_name || first_name.length > 80 || last_name.length > 80) return { error: "Enter first and last names, each under 80 characters." };
  if (!["learning", "intermediate", "advanced", "professional"].includes(learning_mode)) return { error: "Choose a valid learning mode." };
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format(); } catch { return { error: "Enter a valid timezone such as Africa/Lagos." }; }
  try { await ProfileRepository.updateOnboarding(await createClient(), user.id, { first_name, last_name, timezone, learning_mode: learning_mode as LearningMode }); }
  catch { return { error: "Your preferences could not be saved. Please try again." }; }
  revalidatePath("/", "layout");
  return { success: "Preferences saved." };
}

export async function updateNotificationPreferences(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { user } = await requireTrader();

  const readBool = (key: string) => form.get(key) === "on" || form.get(key) === "true";

  const quietStartRaw = String(form.get("quiet_hours_start") ?? "").trim();
  const quietEndRaw = String(form.get("quiet_hours_end") ?? "").trim();

  if (!isValidQuietHourInput(quietStartRaw) || !isValidQuietHourInput(quietEndRaw)) {
    return {
      error: "Quiet hours must use 24-hour HH:MM format (for example 22:00 and 06:00).",
    };
  }

  if ((quietStartRaw && !quietEndRaw) || (!quietStartRaw && quietEndRaw)) {
    return {
      error: "Provide both quiet hours start and end times, or leave both blank.",
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("notification_preferences").upsert(
    {
      user_id: user.id,
      push_enabled: readBool("push_enabled"),
      setup_alerts_enabled: readBool("setup_alerts_enabled"),
      killzone_alerts_enabled: readBool("killzone_alerts_enabled"),
      london_killzone: readBool("london_killzone"),
      ny_killzone: readBool("ny_killzone"),
      asian_killzone: readBool("asian_killzone"),
      high_impact_news_alerts: readBool("high_impact_news_alerts"),
      quiet_hours_start: normalizeQuietHour(quietStartRaw),
      quiet_hours_end: normalizeQuietHour(quietEndRaw),
    },
    { onConflict: "user_id" },
  );

  if (error) {
    console.error("smartpulse.settings.notification_prefs_failed", {
      code: error.code,
    });
    return {
      error:
        "Unable to save notification preferences. Ensure the latest database migration has been applied.",
    };
  }

  revalidatePath("/settings");
  revalidatePath("/", "layout");
  return { success: "Notification preferences saved." };
}
