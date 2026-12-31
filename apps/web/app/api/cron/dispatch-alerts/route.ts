import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { observeAlerts } from "@/lib/alerts/observe";
import {
  evaluateEntitlement,
  type AdminRoleRow,
  type EntitlementRow,
} from "@/lib/billing/entitlement";
import { isFcmConfigured, sendFcmMessage } from "@/lib/notifications/fcm";
import { mergeNotificationPreferences } from "@/lib/notifications/preferences";
import { isWithinQuietHours } from "@/lib/notifications/quiet-hours";

export const runtime = "nodejs";
export const maxDuration = 60;

interface AlertEventRow {
  id: string;
  user_id: string;
  symbol: string;
  previous_state: string;
  current_state: string;
  observed_at: string;
}

function verifyCronSecret(request: Request): "ok" | "unconfigured" | "unauthorized" {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret.length < 16) {
    return "unconfigured";
  }

  const received = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (
    Buffer.byteLength(received) !== Buffer.byteLength(expected) ||
    !timingSafeEqual(Buffer.from(received), Buffer.from(expected))
  ) {
    return "unauthorized";
  }

  return "ok";
}

function formatStateSummary(raw: string): string {
  return raw.replaceAll("_", " ").replaceAll(":", " · ");
}

export async function POST(request: Request) {
  const auth = verifyCronSecret(request);
  if (auth === "unconfigured") {
    return NextResponse.json(
      { error: "CRON_SECRET is not configured." },
      { status: 503 },
    );
  }
  if (auth === "unauthorized") {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const admin = getAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Supabase service role client is unavailable." },
      { status: 503 },
    );
  }

  let observed = { checked: 0, unavailable: 0 };
  try {
    observed = await observeAlerts(admin);
  } catch (error) {
    console.warn("smartpulse.cron.observe_alerts_failed", {
      message: error instanceof Error ? error.message : "unknown",
    });
  }

  const fcmConfigured = isFcmConfigured();
  const windowStartIso = new Date(Date.now() - 30 * 60_000).toISOString();

  const { data: pendingEvents, error: eventsError } = await admin
    .from("market_alert_events")
    .select("id, user_id, symbol, previous_state, current_state, observed_at")
    .is("push_dispatched_at", null)
    .gte("created_at", windowStartIso)
    .order("created_at", { ascending: true })
    .limit(50);

  if (eventsError) {
    return NextResponse.json(
      {
        observed,
        error: "Unable to query undispatched market alert events.",
      },
      { status: 500 },
    );
  }

  const events = (pendingEvents ?? []) as AlertEventRow[];
  let dispatched = 0;
  let skippedQuietHours = 0;
  let skippedEntitlement = 0;
  let skippedPrefs = 0;
  let failed = 0;

  const now = new Date();
  const nowIso = now.toISOString();

  for (const event of events) {
    const [entRes, adminRes, prefsRes, profileRes, tokensRes] =
      await Promise.all([
        admin
          .from("subscription_entitlements")
          .select("*")
          .eq("user_id", event.user_id)
          .maybeSingle(),
        admin
          .from("admin_roles")
          .select("role, granted_permanent_elite")
          .eq("user_id", event.user_id)
          .maybeSingle(),
        admin
          .from("notification_preferences")
          .select("*")
          .eq("user_id", event.user_id)
          .maybeSingle(),
        admin
          .from("profiles")
          .select("timezone")
          .eq("id", event.user_id)
          .maybeSingle(),
        admin
          .from("device_push_tokens")
          .select("id, token")
          .eq("user_id", event.user_id)
          .eq("is_active", true),
      ]);

    const entitlement = evaluateEntitlement(
      (entRes.data as EntitlementRow | null) ?? null,
      (adminRes.data as AdminRoleRow | null) ?? null,
    );

    if (!entitlement.canUseRealtimeAlerts) {
      skippedEntitlement++;
      await admin
        .from("market_alert_events")
        .update({ push_dispatched_at: nowIso })
        .eq("id", event.id);
      continue;
    }

    const prefs = mergeNotificationPreferences(
      prefsRes.data as Record<string, unknown> | null,
    );

    if (!prefs.push_enabled || !prefs.setup_alerts_enabled) {
      skippedPrefs++;
      await admin
        .from("market_alert_events")
        .update({ push_dispatched_at: nowIso })
        .eq("id", event.id);
      continue;
    }

    const timezone =
      (profileRes.data as { timezone?: string | null } | null)?.timezone ?? "UTC";

    if (
      isWithinQuietHours(
        prefs.quiet_hours_start,
        prefs.quiet_hours_end,
        timezone,
        now,
      )
    ) {
      skippedQuietHours++;
      continue;
    }

    const tokens = (tokensRes.data ?? []) as Array<{ id: string; token: string }>;
    if (tokens.length === 0) {
      await admin
        .from("market_alert_events")
        .update({ push_dispatched_at: nowIso })
        .eq("id", event.id);
      continue;
    }

    if (!fcmConfigured) {
      failed += tokens.length;
      continue;
    }

    const deepLink = `/intelligence?symbol=${encodeURIComponent(event.symbol)}`;
    const staleTokenIds: string[] = [];
    let eventSent = 0;

    for (const row of tokens) {
      const result = await sendFcmMessage({
        token: row.token,
        title: `SmartPulse · ${event.symbol} Setup Update`,
        body: `${event.symbol} shifted to ${formatStateSummary(event.current_state)}. Tap to inspect structure.`,
        data: {
          type: "setup_alert",
          symbol: event.symbol,
          url: deepLink,
        },
      });

      if (result.ok) {
        eventSent++;
        dispatched++;
      } else {
        failed++;
        if (result.shouldDeactivateToken) {
          staleTokenIds.push(row.id);
        }
      }
    }

    if (staleTokenIds.length > 0) {
      await admin
        .from("device_push_tokens")
        .update({ is_active: false })
        .in("id", staleTokenIds);
    }

    if (eventSent > 0 || staleTokenIds.length === tokens.length) {
      await admin
        .from("market_alert_events")
        .update({ push_dispatched_at: nowIso })
        .eq("id", event.id);
    }
  }

  console.info("smartpulse.cron.dispatch_alerts", {
    observed,
    eventsFound: events.length,
    dispatched,
    skippedQuietHours,
    skippedEntitlement,
    skippedPrefs,
    failed,
    fcmConfigured,
  });

  return NextResponse.json({
    observed,
    dispatched,
    skippedQuietHours,
    skippedEntitlement,
    skippedPrefs,
    failed,
    fcmConfigured,
  });
}
